extends "res://tests/tests.gd"
## What the plugin adds to the rules: when the game hears of what, and saved games.

const GATE: DiscoConversation = preload("res://discologue/gate.disco")
const PIER: DiscoConversation = preload("res://discologue/conversations/pier.disco")
const TRUST = DiscoState.Voices.guard1.TRUST

## What the game heard, in order.
var heard: Array[String] = []


func _ready() -> void:
	Discologue.conversation_started.connect(_on_started)
	Discologue.signal_emitted.connect(func(signal_name, fields, _run): heard.append("%s %s" % [signal_name, fields]))
	Discologue.value_changed.connect(func(id, value): heard.append("%s = %s" % [id, value]))


func _on_started(run: DiscoRun) -> void:
	var who := run.conversation.identifier
	heard.append("%s started" % who)
	run.passage_arrived.connect(func(passage): heard.append("%s at %s" % [who, passage.id]))
	run.options_changed.connect(func(passage): heard.append("%s offers %s" % [who, available(passage)]))
	run.passage_missing.connect(func(): heard.append("%s lost" % who))
	run.ended.connect(func(): heard.append("%s ended" % who))


func available(passage: DiscoPassage) -> Array:
	return ids(passage.options.filter(func(option): return not option.is_locked))


func expect_heard(expected: Array[String], about: String) -> void:
	expect(heard, expected, about)
	heard.clear()


func test_the_first_passage_arrives_after_the_game_could_connect() -> void:
	heard.clear()
	var run := Discologue.start(GATE)
	expect_heard(["gate started"], "right away")
	expect(run.passage.id, "gate", "it can already be looked at")
	await get_tree().process_frame
	expect_heard(["gate at gate"], "a frame later")


func test_what_a_passage_holds() -> void:
	var passage := Discologue.start(GATE).passage
	expect(passage.text, "Who goes there?", "text")
	expect(passage.skill_check, "Perception, Easy, Success", "skill check")
	expect([passage.voice.name, passage.voice.identifier, passage.voice.title], ["Guard", "guard1", "Night watch"], "voice")
	expect(passage.voice.color.to_html(false), "5cb0d6", "color")
	expect(passage.voice.portrait.get_size(), Vector2(6, 8), "portrait")
	expect(ids(passage.options), ["lie", "bribe", "lost", "leave"], "options")
	expect(passage.options.map(func(option): return option.is_locked), [false, true, false, false], "locked")
	expect(ids(passage.hidden_options), ["secret"], "hidden")
	expect(passage.options[0].tone_tag, "Rhetoric", "tone tag")
	expect(passage.options[3].text, "", "an option that only continues")


func test_a_pulled_conversation_uses_what_the_game_shares() -> void:
	var passage := Discologue.start(PIER).passage
	expect(passage.voice.identifier, "guard1", "voice")
	expect(passage.options[0].is_locked, true, "trust is too low")
	Discologue.set_value(TRUST, 2)
	expect(Discologue.get_run(PIER).passage.options[0].is_locked, false, "trust is high enough")


func test_a_skill_check_decides_what_comes_next() -> void:
	var run := Discologue.start(GATE)
	await get_tree().process_frame
	heard.clear()
	var roll := func(signal_name: String, fields: Dictionary, from: DiscoRun):
		expect(from == run and signal_name == "skill_check" and fields == {"skill": "rhetoric", "difficulty": 8.0}, true, "signal")
		expect(Discologue.get_value(TRUST), 3.0, "the State Mutations were applied before the Signal")
		expect(run.passage.id, "gate", "the next Passage hasn't arrived yet")
		expect(run.choose("lie"), false, "and nothing can be chosen until then")
		Discologue.set_value(DiscoState.Game.CHECK_PASSED, true)
	Discologue.signal_emitted.connect(roll)
	expect(run.choose("lie"), true, "chosen")
	Discologue.signal_emitted.disconnect(roll)
	expect_heard([
		"20 = 3.0",
		"22 = true",
		"skill_check " + str({"skill": "rhetoric", "difficulty": 8.0}),
		"21 = true",
		"gate at after",
	], "order")
	expect(available(run.passage), ["pass"], "what the check decided")


func test_the_game_says_when_the_last_passage_is_over() -> void:
	var run := Discologue.start(GATE)
	run.choose("lie")
	run.choose("fail")
	heard.clear()
	expect([run.passage.is_last, run.passage.voice, run.has_ended()], [true, null, false], "at the last Passage")
	run.end()
	expect_heard(["gate ended"], "ended")
	expect([run.passage, run.has_ended(), Discologue.get_runs().size()], [null, true, 0], "after")
	expect(run.choose("fail"), false, "choosing after the end")
	run.end()
	expect_heard([], "it ends only once")


func test_an_option_can_end_it() -> void:
	var run := Discologue.start(GATE)
	expect(run.choose("leave"), true, "chosen")
	expect(run.has_ended(), true, "ended")


func test_options_change_while_paused() -> void:
	var run := Discologue.start(GATE)
	await get_tree().process_frame
	heard.clear()
	Discologue.set_value(TRUST, 2)
	expect_heard(["20 = 2.0"], "nothing that matters to an option")
	Discologue.set_value(TRUST, 2.0)
	expect_heard([], "the same value")
	Discologue.set_value(TRUST, 5)
	expect_heard(["20 = 5.0", "gate offers " + str(["lie", "bribe", "lost", "leave"])], "unlocked")
	Discologue.set_value(DiscoState.Conversations.gate.MOOD, &"tense")
	heard.clear()
	expect(ids(run.passage.hidden_options), [], "no longer hidden")
	run.go_to("wall")
	expect(run.passage.is_stuck, true, "stuck")
	expect_heard(["gate at wall"], "went there")
	Discologue.set_value(TRUST, 101)
	expect(run.passage.is_stuck, false, "no longer stuck")


func test_values_it_cannot_have() -> void:
	expect(Discologue.set_value(TRUST, "high"), false, "text in a number")
	expect(Discologue.set_value(TRUST, null), false, "null")
	expect(Discologue.set_value(TRUST, INF), false, "infinity")
	expect(Discologue.set_value(DiscoState.Conversations.gate.MOOD, "bored"), false, "not one of the enum")
	expect(Discologue.set_value("nope", 1), false, "no such State Variable")
	expect(Discologue.get_value("nope"), null, "no such State Variable")
	expect(Discologue.get_value(TRUST), 1.0, "unchanged")


func test_several_conversations_share_values() -> void:
	var gate := Discologue.start(GATE)
	var pier := Discologue.start(PIER)
	await get_tree().process_frame
	expect(Discologue.start(GATE), null, "the same one twice")
	expect(Discologue.get_runs().size(), 2, "running")
	expect(Discologue.get_run(PIER) == pier, true, "get_run")
	expect(pier.passage.is_stuck, true, "before")
	heard.clear()
	gate.choose("lie")
	expect(heard.has("pier offers " + str(["friend"])), true, "the other one's options changed")


func test_values_of_a_conversation_that_is_not_going_on() -> void:
	Discologue.set_value(DiscoState.Conversations.pier.TIDE, "high")
	Discologue.set_value(DiscoState.Conversations.gate.ASKED, true)
	expect(Discologue.get_value(DiscoState.Conversations.pier.TIDE), "high", "kept")
	Discologue.start(GATE)
	expect(Discologue.get_value(DiscoState.Conversations.gate.ASKED), false, "Auto-reset")
	Discologue.start(PIER)
	expect(Discologue.get_value(DiscoState.Conversations.pier.TIDE), "high", "not Auto-reset")


func test_a_deleted_passage() -> void:
	var run := Discologue.start(GATE)
	await get_tree().process_frame
	heard.clear()
	expect(run.choose("lost"), true, "chosen")
	expect_heard(["gate lost"], "told")
	expect([run.passage, run.is_missing(), run.has_ended()], [null, true, false], "still paused")
	expect(run.choose("lie"), false, "nothing to choose")
	expect(run.go_to("last"), true, "the game sends it elsewhere")
	expect([run.is_missing(), run.passage.id], [false, "last"], "there")


func test_a_saved_game() -> void:
	Discologue.start(GATE).choose("lie")
	Discologue.start(PIER)
	var saved := JSON.stringify(Discologue.save_data())

	Discologue.reset()
	expect([Discologue.get_runs().size(), Discologue.get_value(TRUST)], [0, 1.0], "reset")
	var other := Discologue.start(GATE)
	heard.clear()
	expect(Discologue.load_data(JSON.parse_string(saved)), true, "loaded")
	expect(other.has_ended(), true, "what was going on ended")
	expect(Discologue.get_value(TRUST), 3.0, "value")
	expect(Discologue.get_value(DiscoState.Conversations.gate.ASKED), true, "loading isn't starting")
	expect(Discologue.get_run(GATE).passage.id, "after", "where it was")
	await get_tree().process_frame
	expect_heard(["gate ended", "20 = 3.0", "22 = true", "gate started", "pier started", "gate at after", "pier at gate"], "order")


func test_saving_while_a_signal_arrives() -> void:
	var run := Discologue.start(GATE)
	var saved := [{}]
	var save := func(_name, _fields, _run): saved[0] = Discologue.save_data()
	Discologue.signal_emitted.connect(save)
	run.choose("lie")
	Discologue.signal_emitted.disconnect(save)
	Discologue.load_data(saved[0])
	expect(Discologue.get_run(GATE).passage.id, "after", "the choice isn't there to be made again")


func test_saved_games_that_no_longer_fit() -> void:
	var data := {"version": 1, "values": {TRUST: "text", "gone": 1}, "conversations": {"10": "deleted", "99": "x"}}
	heard.clear()
	expect(Discologue.load_data(data), true, "loaded")
	expect(Discologue.get_value(TRUST), 1.0, "a value that no longer fits")
	expect(Discologue.get_runs().size(), 1, "a Conversation that's gone")
	await get_tree().process_frame
	expect_heard(["gate started", "gate lost"], "a Passage that's gone")
	for bad in [{}, {"version": 2, "values": {}, "conversations": {}}, {"version": 1, "values": [], "conversations": {}}]:
		expect(Discologue.load_data(bad), false, str(bad))
	expect(Discologue.get_runs().size(), 1, "nothing changed")


func test_a_signal_can_send_the_conversation_elsewhere() -> void:
	var run := Discologue.start(GATE)
	Discologue.signal_emitted.connect(func(_name, _fields, from): from.go_to("last"), CONNECT_ONE_SHOT)
	run.choose("lie")
	expect(run.passage.id, "last", "stays there")
	Discologue.reset()
	run = Discologue.start(GATE)
	Discologue.signal_emitted.connect(func(_name, _fields, from): from.end(), CONNECT_ONE_SHOT)
	run.choose("lie")
	expect([run.has_ended(), run.passage], [true, null], "stays ended")


func test_ending_before_the_first_passage() -> void:
	heard.clear()
	Discologue.start(GATE).end()
	await get_tree().process_frame
	expect_heard(["gate started", "gate ended"], "the Passage never arrives")


func test_nothing_to_start() -> void:
	expect(Discologue.start(null), null, "null")
	expect(Discologue.start(DiscoConversation.new()), null, "empty")


func test_loading_on_another_thread() -> void:
	const PATH = "res://tests/extra.disco"
	ResourceLoader.load_threaded_request(PATH, "", true, ResourceLoader.CACHE_MODE_IGNORE)
	while ResourceLoader.load_threaded_get_status(PATH) == ResourceLoader.THREAD_LOAD_IN_PROGRESS:
		await get_tree().process_frame
	var conversation: DiscoConversation = ResourceLoader.load_threaded_get(PATH)
	expect(conversation.title, "Extra", "loaded")
	expect(Discologue.start(conversation).passage.text, "Not in the discologue folder.", "plays")
