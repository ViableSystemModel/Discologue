extends "res://tests/tests.gd"
## What the plugin adds to the rules: when the game hears of what, and saved games.

const GATE: DiscoConversation = preload("res://discologue/gate.disco")
const PIER: DiscoConversation = preload("res://discologue/conversations/pier.disco")
const TRUST = DiscoState.Voices.guard1.TRUST
const FORCE_DOOR = DiscoState.Conversations.gate.Checks.FORCE_DOOR

## What the game heard, in order.
var heard: Array[String] = []


func _ready() -> void:
	Discologue.conversation_started.connect(_on_started)
	Discologue.signal_emitted.connect(func(signal_name, fields, _run): heard.append("%s %s" % [signal_name, fields]))
	Discologue.check_attempted.connect(func(check): heard.append("asked for %s" % check.name))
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
	expect(passage.check, null, "no Skill Check led there")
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


func test_the_game_can_change_values_when_it_gets_a_signal() -> void:
	var run := Discologue.start(GATE)
	await get_tree().process_frame
	heard.clear()
	var decide := func(signal_name: String, fields: Dictionary, from: DiscoRun):
		expect(from == run and signal_name == "lied" and fields == {"to": "guard", "times": 1.0}, true, "signal")
		expect(Discologue.get_value(TRUST), 3.0, "the State Mutations were applied before the Signal")
		expect(run.passage.id, "gate", "the next Passage hasn't arrived yet")
		expect(run.choose("lie"), false, "and nothing can be chosen until then")
		Discologue.set_value(DiscoState.Game.BELIEVED, true)
	Discologue.signal_emitted.connect(decide)
	expect(run.choose("lie"), true, "chosen")
	Discologue.signal_emitted.disconnect(decide)
	expect_heard([
		"20 = 3.0",
		"22 = true",
		"lied " + str({"to": "guard", "times": 1.0}),
		"21 = true",
		"gate at after",
	], "order")
	expect(available(run.passage), ["pass"], "what the game decided")


## At the Passage with Skill Checks, with nothing heard yet.
func at_the_door() -> DiscoRun:
	var run := Discologue.start(GATE)
	run.go_to("door")
	heard.clear()
	return run


func test_a_skill_check_that_is_answered_later() -> void:
	var run := at_the_door()
	expect(available(run.passage), ["force"], "one without a skill can't be chosen")
	expect(run.choose("force"), true, "chosen")
	expect_heard(["20 = 3.0", "braced " + str({}), "asked for force_door"], "until the check")
	var check := run.check
	expect([check.id, check.name, check.difficulty, check.succeeded], [FORCE_DOOR, "force_door", 12.0, null], "the check")
	expect([check.skill.identifier, check.run == run], ["strength", true], "its skill and run")
	expect([run.passage.id, run.passage.options, run.passage.is_last, run.passage.is_stuck], ["door", [], false, false], "waiting")
	expect(Discologue.get_check_result(FORCE_DOOR), null, "no result yet")
	for frame in 3:
		await get_tree().process_frame
	expect_heard([], "it waits")

	expect(check.answer(true), true, "answered")
	expect_heard(["20 = 13.0", "opened " + str({}), "gate at last"], "after the answer")
	expect([run.check, check.succeeded, Discologue.get_check_result(FORCE_DOOR)], [null, true, true], "the result")
	var led_here := run.passage.check
	expect([led_here.id, led_here.succeeded, led_here.skill.name], [FORCE_DOOR, true, "Strength"], "what led there")
	var errors := listen()
	expect(check.answer(false), false, "only the first answer counts")
	OS.remove_logger(errors)
	expect(errors.heard, [], "which isn't a mistake")
	expect([check.succeeded, Discologue.get_check_result(FORCE_DOOR), run.passage.id], [true, true, "last"], "unchanged")


func test_a_skill_check_that_is_answered_right_away() -> void:
	var run := at_the_door()
	Discologue.check_attempted.connect(func(check): check.answer(false), CONNECT_ONE_SHOT)
	expect(run.choose("force"), true, "chosen")
	expect_heard(
		["20 = 3.0", "braced " + str({}), "asked for force_door", "20 = 1.0", "bruised " + str({}), "gate at door"], "order"
	)
	expect([run.passage.check.succeeded, available(run.passage)], [false, ["force"]], "it can be tried again")


func test_an_answer_for_another_attempt() -> void:
	var run := at_the_door()
	run.choose("force")
	var first := run.check
	first.answer(false)
	run.choose("force")
	expect(first.answer(true), false, "the attempt before this one")
	expect(run.check != null, true, "it still waits")
	var second := run.check
	Discologue.reset()
	run = at_the_door()
	run.choose("force")
	expect(second.answer(true), false, "from the playthrough before this one")
	expect([run.check != null, Discologue.get_check_result(FORCE_DOOR)], [true, null], "it still waits")
	var third := run.check
	run.end()
	expect([run.check, third.answer(true), run.has_ended()], [null, false, true], "after the end")


func test_nothing_else_goes_on_while_waiting() -> void:
	var run := at_the_door()
	run.choose("force")
	heard.clear()
	expect(run.choose("force"), false, "choosing")
	expect(run.go_to("last"), false, "going elsewhere")
	Discologue.set_value(TRUST, 50)
	expect_heard(["20 = 50.0"], "its Response Options don't matter now")
	run.check.answer(false)
	expect(available(run.passage), ["force", "knock"], "they do again")


func test_a_signal_can_send_the_conversation_elsewhere_instead_of_asking() -> void:
	var run := at_the_door()
	Discologue.signal_emitted.connect(func(_name, _fields, from): from.go_to("after"), CONNECT_ONE_SHOT)
	run.choose("force")
	expect([run.check, run.passage.id], [null, "after"], "before the check")
	expect(heard.has("asked for force_door"), false, "it isn't asked")
	run = null
	Discologue.reset()
	run = at_the_door()
	run.choose("force")
	Discologue.signal_emitted.connect(func(_name, _fields, from): from.go_to("wall"), CONNECT_ONE_SHOT)
	run.check.answer(true)
	expect([run.passage.id, run.passage.check], ["wall", null], "after the answer")


func test_a_skill_check_that_nothing_handles() -> void:
	var handlers := Discologue.check_attempted.get_connections()
	for handler in handlers:
		Discologue.check_attempted.disconnect(handler.callable)
	var errors := listen()
	var run := at_the_door()
	run.choose("force")
	expect(errors.heard.size(), 1, "errors")
	expect("force_door" in errors.heard[0] and "Discologue.check_attempted" in errors.heard[0], true, "says how to")

	# The game may connect only after changing scenes.
	errors.heard.clear()
	Discologue.load_data(Discologue.save_data())
	await get_tree().process_frame
	OS.remove_logger(errors)
	for handler in handlers:
		Discologue.check_attempted.connect(handler.callable)
	expect(errors.heard, [], "after loading")
	expect(Discologue.get_run(GATE).check.answer(true), true, "it can still be answered")


## Hears errors until it's removed from OS.
func listen() -> Errors:
	var errors := Errors.new()
	OS.add_logger(errors)
	return errors


class Errors extends Logger:
	var heard: Array[String] = []

	func _log_error(_function, _file, _line, code, rationale, _notify, _type, _backtraces) -> void:
		heard.append(rationale if rationale else code)


func test_saving_while_a_skill_check_waits() -> void:
	at_the_door().choose("force")
	var before := Discologue.get_run(GATE).check
	var saved := JSON.stringify(Discologue.save_data())
	Discologue.reset()
	heard.clear()
	expect(Discologue.load_data(JSON.parse_string(saved)), true, "loaded")
	var run := Discologue.get_run(GATE)
	var check := run.check
	expect([check.name, run.passage.id, run.choose("force")], ["force_door", "door", false], "it already waits")
	await get_tree().process_frame
	expect_heard(["20 = 3.0", "gate started", "asked for force_door"], "it's asked again, once")
	expect(run.check == check, true, "for the same attempt")
	expect(before.answer(true), false, "the one from before loading")
	expect(check.answer(true), true, "answered")
	expect(run.passage.id, "last", "it goes on")

	saved = JSON.stringify(Discologue.save_data())
	Discologue.reset()
	expect(Discologue.get_check_result(FORCE_DOOR), null, "a new playthrough")
	Discologue.load_data(JSON.parse_string(saved))
	expect(Discologue.get_check_result(FORCE_DOOR), true, "the result")
	var led_here := Discologue.get_run(GATE).passage.check
	expect([led_here.id, led_here.succeeded], [FORCE_DOOR, true], "what led there")


func test_saving_before_a_skill_check_is_asked() -> void:
	var saved := [{}, {}]
	var run := at_the_door()
	Discologue.signal_emitted.connect(func(_name, _fields, _run): saved[0] = Discologue.save_data(), CONNECT_ONE_SHOT)
	run.choose("force")
	Discologue.signal_emitted.connect(func(_name, _fields, _run): saved[1] = Discologue.save_data(), CONNECT_ONE_SHOT)
	run.check.answer(true)
	Discologue.load_data(saved[0])
	expect([Discologue.get_run(GATE).check != null, Discologue.get_value(TRUST)], [true, 3.0], "while what was chosen applies")
	Discologue.load_data(saved[1])
	run = Discologue.get_run(GATE)
	expect([run.check, run.passage.id, Discologue.get_value(TRUST)], [null, "last", 13.0], "while the outcome applies")


func test_results_of_skill_checks_that_do_not_exist() -> void:
	expect(Discologue.get_check_result("nope"), null, "no such Skill Check")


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
	var data := {
		"version": 2,
		"values": {TRUST: "text", "gone": 1},
		"check_results": {"gone": true},
		"conversations": {"10": {"passage": "deleted"}, "99": {"passage": "x"}},
	}
	heard.clear()
	expect(Discologue.load_data(data), true, "loaded")
	expect(Discologue.get_value(TRUST), 1.0, "a value that no longer fits")
	expect(Discologue.get_runs().size(), 1, "a Conversation that's gone")
	await get_tree().process_frame
	expect_heard(["gate started", "gate lost"], "a Passage that's gone")
	var bad := func(change: Dictionary): expect(Discologue.load_data(data.merged(change, true)), false, str(change))
	bad.call({"version": 3})
	bad.call({"values": []})
	bad.call({"check_results": {"30": "yes"}})
	bad.call({"conversations": {"10": "gate"}})
	expect(Discologue.load_data({}), false, "empty")
	expect(Discologue.get_runs().size(), 1, "nothing changed")


func test_saved_games_that_wait_for_a_skill_check_that_can_no_longer_be_asked() -> void:
	# One was deleted, and the other lost its skill.
	for id in ["gone", DiscoState.Conversations.gate.Checks.LISTEN]:
		var place := {"passage": "door", "waits_for": id}
		Discologue.load_data({"version": 2, "values": {}, "check_results": {}, "conversations": {"10": place}})
		heard.clear()
		await get_tree().process_frame
		expect_heard(["gate at door"], "the Passage arrives instead")
		var run := Discologue.get_run(GATE)
		expect([run.check, available(run.passage)], [null, ["force"]], "the player chooses again")


func test_saved_games_from_before_skill_checks() -> void:
	expect(Discologue.load_data({"version": 1, "values": {TRUST: 7}, "conversations": {"10": "after"}}), true, "loaded")
	expect([Discologue.get_value(TRUST), Discologue.get_run(GATE).passage.id], [7.0, "after"], "goes on")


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
