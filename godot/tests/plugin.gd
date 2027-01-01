extends "res://tests/tests.gd"
## What the plugin adds to the rules: when the game hears of what, and saved games.

const GATE: DiscoConversation = preload("res://discologue/gate.disco")
const PIER: DiscoConversation = preload("res://discologue/conversations/pier.disco")
const CAVE: DiscoConversation = preload("res://discologue/cave.disco")
const SHAFT: DiscoConversation = preload("res://discologue/shaft.disco")
const TRUST = DiscoState.Voices.guard1.TRUST
const FORCE_DOOR = DiscoState.Conversations.gate.Checks.FORCE_DOOR
const CAVE_STATE = DiscoState.Conversations.cave
const CAVE_CHECKS = CAVE_STATE.Checks
const VAULT: DiscoConversation = preload("res://discologue/vault.disco")
const VAULT_CHECKS = DiscoState.Conversations.vault.Checks
const HUB: DiscoConversation = preload("res://discologue/hub.disco")
const HUB_STATE = DiscoState.Conversations.hub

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


## Starts it, until the game has had what's first.
func begin(conversation: DiscoConversation) -> DiscoRun:
	var run := Discologue.start(conversation)
	await get_tree().process_frame
	return run


func test_the_first_passage_arrives_after_the_game_could_connect() -> void:
	heard.clear()
	var run := Discologue.start(GATE)
	expect_heard(["gate started"], "right away")
	expect([run.passage, run.check, run.is_missing(), run.has_ended()], [null, null, false, false], "nothing is there yet")
	await get_tree().process_frame
	expect_heard(["gate at gate"], "a frame later")
	expect(run.passage.id, "gate", "it's there")


func test_what_a_passage_holds() -> void:
	var passage := (await begin(GATE)).passage
	expect([passage.id, passage.title, passage.text], ["gate", "At the gate", "Who goes there?"], "text")
	expect([passage.is_last, passage.is_stuck, passage.is_continuing], [false, false, false], "there's something to choose")
	expect(passage.checks.size(), 0, "no Check led there")
	expect([passage.voice.name, passage.voice.identifier, passage.voice.title], ["Guard", "guard1", "Night watch"], "voice")
	expect(passage.voice.color.to_html(false), "5cb0d6", "color")
	expect(passage.voice.portrait.get_size(), Vector2(6, 8), "portrait")
	expect(ids(passage.options), ["lie", "bribe", "lost", "leave"], "options")
	expect(passage.options.map(func(option): return option.is_locked), [false, true, false, false], "locked")
	expect(ids(passage.hidden_options), ["secret"], "hidden")
	expect(passage.options[0].tone_tag, "Persuasion", "tone tag")
	expect(passage.options[3].text, "", "an option that only continues")


func test_a_pulled_conversation_uses_what_the_game_shares() -> void:
	var passage := (await begin(PIER)).passage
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


## At the Passage with Checks, with nothing heard yet.
func at_the_door() -> DiscoRun:
	var run := Discologue.start(GATE)
	run.go_to("door")
	heard.clear()
	return run


func test_a_check_that_is_answered_later() -> void:
	var run := at_the_door()
	expect(available(run.passage), ["force"], "before the choice")
	var ahead: DiscoCheck = run.passage.options[0].check
	expect([ahead.id, ahead.voice.name, ahead.difficulty], [FORCE_DOOR, "Vigor", 12.0], "what the player can see")
	expect([ahead.succeeded, ahead.answer(true)], [null, false], "not attempted yet")
	expect(run.choose("force"), true, "chosen")
	expect_heard(["20 = 3.0", "braced " + str({}), "asked for force_door"], "until the check")
	expect(ahead.answer(true), false, "only the one that the game got can be answered")
	var check := run.check
	expect([check.id, check.name, check.difficulty, check.succeeded], [FORCE_DOOR, "force_door", 12.0, null], "the check")
	expect([check.voice.identifier, check.run == run], ["vigor", true], "its Voice and run")
	expect([run.passage.id, run.passage.options, run.passage.is_last, run.passage.is_stuck], ["door", [], false, false], "waiting")
	expect(Discologue.get_check_result(FORCE_DOOR), null, "no result yet")
	for frame in 3:
		await get_tree().process_frame
	expect_heard([], "it waits")

	expect(check.answer(true), true, "answered")
	expect_heard(["20 = 13.0", "opened " + str({}), "gate at last"], "after the answer")
	expect([run.check, check.succeeded, Discologue.get_check_result(FORCE_DOOR)], [null, true, true], "the result")
	var led_here := run.passage.checks[0]
	expect([led_here.id, led_here.succeeded, led_here.voice.name], [FORCE_DOOR, true, "Vigor"], "what led there")
	expect(run.passage.checks.size(), 1, "nothing else did")
	var errors := listen()
	expect(check.answer(false), false, "only the first answer counts")
	OS.remove_logger(errors)
	expect(errors.heard, [], "which isn't a mistake")
	expect([check.succeeded, Discologue.get_check_result(FORCE_DOOR), run.passage.id], [true, true, "last"], "unchanged")


func test_a_check_that_is_answered_right_away() -> void:
	var run := at_the_door()
	Discologue.check_attempted.connect(func(check): check.answer(false), CONNECT_ONE_SHOT)
	expect(run.choose("force"), true, "chosen")
	expect_heard(
		["20 = 3.0", "braced " + str({}), "asked for force_door", "20 = 1.0", "bruised " + str({}), "gate at door"], "order"
	)
	expect([run.passage.checks[0].succeeded, available(run.passage)], [false, ["force"]], "it can be tried again")
	expect(run.passage.options[0].check.succeeded, null, "another attempt")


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
	expect([run.passage.id, run.passage.checks.size()], ["wall", 0], "after the answer")


func test_a_check_that_nothing_handles() -> void:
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


func test_saving_while_a_check_waits() -> void:
	at_the_door().choose("force")
	var before := Discologue.get_run(GATE).check
	var saved := JSON.stringify(Discologue.save_data())
	Discologue.reset()
	heard.clear()
	expect(Discologue.load_data(JSON.parse_string(saved)), true, "loaded")
	var run := Discologue.get_run(GATE)
	expect([run.check, run.is_missing(), run.passage.id, run.passage.options], [null, false, "door", []], "it isn't asked yet")
	Discologue.set_value(TRUST, 4)
	await get_tree().process_frame
	expect_heard(["20 = 3.0", "gate started", "20 = 4.0", "asked for force_door"], "it's asked again, once")
	var check := run.check
	expect([check.name, run.passage.id, run.choose("force")], ["force_door", "door", false], "it waits")
	expect(before.answer(true), false, "the one from before loading")
	expect(check.answer(true), true, "answered")
	expect(run.passage.id, "last", "it goes on")

	saved = JSON.stringify(Discologue.save_data())
	Discologue.reset()
	expect(Discologue.get_check_result(FORCE_DOOR), null, "a new playthrough")
	Discologue.load_data(JSON.parse_string(saved))
	expect(Discologue.get_check_result(FORCE_DOOR), true, "the result")
	var led_here := Discologue.get_run(GATE).passage.checks[0]
	expect([led_here.id, led_here.succeeded], [FORCE_DOOR, true], "what led there")


func test_saving_before_a_check_is_asked() -> void:
	var saved := [{}, {}]
	var run := at_the_door()
	Discologue.signal_emitted.connect(func(_name, _fields, _run): saved[0] = Discologue.save_data(), CONNECT_ONE_SHOT)
	run.choose("force")
	Discologue.signal_emitted.connect(func(_name, _fields, _run): saved[1] = Discologue.save_data(), CONNECT_ONE_SHOT)
	run.check.answer(true)
	Discologue.load_data(saved[0])
	await get_tree().process_frame
	expect([Discologue.get_run(GATE).check != null, Discologue.get_value(TRUST)], [true, 3.0], "while what was chosen applies")
	Discologue.load_data(saved[1])
	await get_tree().process_frame
	run = Discologue.get_run(GATE)
	expect([run.check, run.passage.id, Discologue.get_value(TRUST)], [null, "last", 13.0], "while the outcome applies")


func test_results_of_checks_that_do_not_exist() -> void:
	expect(Discologue.get_check_result("nope"), null, "no such Check")


## At the cave, which starts with a Check. The game was just asked for it.
func at_the_cave() -> DiscoRun:
	return await begin(CAVE)


## What each Check that led to the current Passage is called, and how it went.
func led_to(passage: DiscoPassage) -> Array:
	return Array(passage.checks).map(func(check): return [check.name, check.succeeded])


## At the first Passage of the cave, after both Checks succeeded.
func at_the_mouth() -> DiscoRun:
	var run := await at_the_cave()
	run.check.answer(true)
	run.check.answer(true)
	return run


func test_a_check_without_a_voice() -> void:
	Discologue.set_value(TRUST, -1)
	var run := at_the_door()
	expect(run.choose("listen"), true, "chosen")
	expect([run.check.name, run.check.voice], ["listen", null], "the check")
	expect(run.check.answer(true), true, "answered")


func test_a_check_before_the_first_passage() -> void:
	heard.clear()
	var run := Discologue.start(CAVE)
	expect_heard(["cave started"], "right away")
	expect([run.passage, run.check, run.is_missing(), run.has_ended()], [null, null, false, false], "nothing was asked yet")
	await get_tree().process_frame
	expect_heard(["asked for feel_draft"], "a frame later")
	expect([run.passage, run.is_missing(), run.check.name, run.check.voice.name], [null, false, "feel_draft", "Observation"], "the check")
	expect([run.choose("enter"), run.proceed(), run.go_to("last")], [false, false, false], "nothing else goes on")
	run.check.answer(false)
	expect_heard(["cave at dark"], "where failure leads")
	expect(led_to(run.passage), [["feel_draft", false]], "what led there")
	expect(Discologue.get_check_result(CAVE_CHECKS.FEEL_DRAFT), false, "the result")


func test_going_elsewhere_before_the_first_check_is_asked() -> void:
	heard.clear()
	var run := Discologue.start(CAVE)
	expect(run.go_to("dark"), true, "the game wasn't asked yet")
	await get_tree().process_frame
	expect_heard(["cave started", "cave at dark"], "it never is")
	Discologue.reset()
	heard.clear()
	run = Discologue.start(CAVE)
	run.end()
	await get_tree().process_frame
	expect_heard(["cave started", "cave ended"], "nor after ending")


func test_values_that_change_before_anything_arrives() -> void:
	const LAMP_LIT = DiscoState.Conversations.shaft.LAMP_LIT
	Discologue.set_value(LAMP_LIT, true)
	Discologue.start(SHAFT)
	var saved := Discologue.save_data()
	heard.clear()
	Discologue.set_value(LAMP_LIT, false)
	await get_tree().process_frame
	expect_heard(["42 = false", "shaft at top"], "a Branch goes by what they are then")

	Discologue.load_data(saved)
	Discologue.set_value(LAMP_LIT, false)
	await get_tree().process_frame
	expect(Discologue.get_run(SHAFT).check, null, "also after saving meanwhile")

	Discologue.reset()
	Discologue.start(SHAFT)
	heard.clear()
	Discologue.set_value(LAMP_LIT, true)
	await get_tree().process_frame
	expect_heard(["42 = true", "asked for see_bottom"], "the other way round")


func test_going_elsewhere_before_the_first_passage_arrives() -> void:
	var run := Discologue.start(SHAFT)
	heard.clear()
	run.go_to(DiscoState.Conversations.shaft.Checks.FIND_FOOTING)
	expect_heard(["asked for find_footing"], "right away")
	expect(run.passage, null, "nothing was said before this")
	run.check.answer(true)
	expect_heard(["shaft at bottom"], "the first")


## What handles Checks may be added to the game at any time.
func test_listening_and_looking_for_a_check_never_gives_the_same_one_twice() -> void:
	var handlers := Discologue.check_attempted.get_connections()
	for handler in handlers:
		Discologue.check_attempted.disconnect(handler.callable)
	var decided := []
	var decide := func(check: DiscoCheck): decided.append(check.name)
	var get_ready := func():
		Discologue.check_attempted.connect(decide)
		for run in Discologue.get_runs():
			if run.check:
				decide.call(run.check)
	Discologue.start(CAVE)
	get_ready.call()
	await get_tree().process_frame
	expect(decided, ["feel_draft"], "in the frame that it started")
	for frames in 2:
		decided.clear()
		Discologue.load_data(Discologue.save_data())
		Discologue.check_attempted.disconnect(decide)
		for frame in frames:
			await get_tree().process_frame
		get_ready.call()
		await get_tree().process_frame
		expect(decided, ["feel_draft"], "%d frames after loading" % frames)
	Discologue.check_attempted.disconnect(decide)
	for handler in handlers:
		Discologue.check_attempted.connect(handler.callable)


func test_several_checks_before_a_passage() -> void:
	var run := await at_the_cave()
	heard.clear()
	run.check.answer(true)
	expect_heard(["asked for hear_water"], "before the Passage arrives")
	expect(run.passage, null, "it hasn't")
	run.check.answer(false)
	expect_heard(["cave at mouth"], "it has")
	expect(led_to(run.passage), [["feel_draft", true], ["hear_water", false]], "both led there")
	expect(run.passage.options.map(func(option): return [option.id, option.is_locked]), [["follow", true], ["enter", false]], "options")
	expect(run.passage.options[0].check, null, "its Condition is about a Check, but it doesn't attempt one")
	var ahead := run.passage.hidden_options[0].check
	expect([ahead.name, ahead.succeeded], ["see_carvings", null], "not attempted")


func test_options_that_come_back_without_a_new_line() -> void:
	var run := await at_the_mouth()
	Discologue.set_value(CAVE_STATE.TORCH_LIT, true)
	heard.clear()
	expect(run.choose("read"), true, "chosen")
	expect_heard(["asked for see_carvings"], "the Check behind it")
	expect([run.passage.id, run.passage.options], ["mouth", []], "still there, with nothing to choose")
	run.check.answer(true)
	expect_heard(["carvings_seen " + str({}), "cave offers " + str(["follow", "read", "enter"])], "the Passage doesn't arrive again")
	expect([run.passage.id, led_to(run.passage)], ["mouth", [["see_carvings", true]]], "what was said last")
	run.choose("read")
	heard.clear()
	run.check.answer(false)
	expect_heard(["cave offers " + str(["follow", "read", "enter"])], "though they're the same as before")


func test_options_before_anything_is_said() -> void:
	var run := Discologue.start(HUB)
	heard.clear()
	run.go_to("hub_options")
	expect_heard(["hub at "], "with nobody saying anything")
	expect([run.passage.id, run.passage.text, run.passage.voice, run.is_missing()], ["", "", null, false], "nothing was said")
	expect(available(run.passage), ["ask", "wait", "leave"], "the options")
	run.choose("wait")
	expect_heard(["hub offers " + str(["ask", "wait", "leave"])], "the same ones again")


func test_going_on_from_a_line() -> void:
	var run := await at_the_mouth()
	expect(run.proceed(), false, "not while there's something to choose")
	run.choose("enter")
	expect(run.proceed(), false, "not while it waits for a Check")
	run.check.answer(true)
	expect([run.passage.id, run.passage.is_continuing, run.passage.is_last, run.passage.options], ["ledge", true, false, []], "a line")
	heard.clear()
	expect(run.proceed(), true, "shown")
	expect_heard(["cave at last"], "the next")
	expect([run.passage.is_continuing, run.passage.is_last, run.proceed()], [false, true, false], "nothing comes after it")


## Going into the cave, where two Checks lead to each other when they fail.
func at_the_ledge() -> DiscoRun:
	var run := await at_the_mouth()
	run.choose("enter")
	return run


func test_checks_that_fail_one_after_the_other() -> void:
	var run := await at_the_ledge()
	expect([run.check.name, run.passage.id, run.passage.options], ["keep_balance", "mouth", []], "still at the one before")
	heard.clear()
	run.check.answer(false)
	expect_heard(["41 = 1.0", "slipped " + str({}), "asked for grab_root"], "the first")
	expect(run.passage.id, "mouth", "still there")
	run.check.answer(true)
	expect_heard(["cave at pit"], "where it leads")
	expect(led_to(run.passage), [["keep_balance", false], ["grab_root", true]], "what led there")

	Discologue.reset()
	run = await at_the_ledge()
	heard.clear()
	run.check.answer(false)
	run.check.answer(false)
	expect_heard(["41 = 1.0", "slipped " + str({}), "asked for grab_root", "cave ended"], "failure led round")
	expect([run.has_ended(), run.passage, run.check], [true, null, null], "ended")


func test_a_game_that_answers_right_away_gets_out_of_a_loop() -> void:
	var run := await at_the_ledge()
	run.end()
	var fail := func(check): check.answer(check.name in ["feel_draft", "hear_water"])
	Discologue.check_attempted.connect(fail)
	heard.clear()
	run = await at_the_cave()
	expect_heard(["cave started", "asked for feel_draft", "asked for hear_water", "cave at mouth"], "to the first Passage")
	run.choose("enter")
	Discologue.check_attempted.disconnect(fail)
	expect_heard(["asked for keep_balance", "41 = 1.0", "slipped " + str({}), "asked for grab_root", "cave ended"], "and out")


func test_a_signal_can_send_the_conversation_elsewhere_after_a_check_failed() -> void:
	var run := await at_the_ledge()
	Discologue.signal_emitted.connect(func(_name, _fields, from): from.go_to("dark"), CONNECT_ONE_SHOT)
	run.check.answer(false)
	expect([run.check, run.passage.id, led_to(run.passage)], [null, "dark", []], "there")
	expect(run.go_to(CAVE_CHECKS.KEEP_BALANCE), true, "going to a Check")
	expect([run.check.name, run.passage.id], ["keep_balance", "dark"], "it's asked")
	var check := run.check
	Discologue.reset()
	expect([check.answer(true), run.has_ended(), Discologue.get_value(CAVE_STATE.FALLS)], [false, true, 0.0], "after a reset")


## Saves and loads as a game would.
func reload(conversation := CAVE) -> DiscoRun:
	var saved := JSON.stringify(Discologue.save_data())
	Discologue.reset()
	heard.clear()
	expect(Discologue.load_data(JSON.parse_string(saved)), true, "loaded")
	heard.clear()
	await get_tree().process_frame
	return Discologue.get_run(conversation)


func test_saving_between_checks() -> void:
	await at_the_cave()
	var run := await reload()
	expect_heard(["asked for feel_draft"], "before the first Passage")
	expect(run.passage, null, "nothing arrived yet")
	run.check.answer(true)
	run = await reload()
	expect_heard(["asked for hear_water"], "not the one that was answered")
	run.check.answer(true)
	run = await reload()
	expect_heard(["cave at mouth"], "none")
	expect([led_to(run.passage), available(run.passage)], [[["feel_draft", true], ["hear_water", true]], ["follow", "enter"]], "what led there")
	Discologue.set_value(CAVE_STATE.TORCH_LIT, true)
	run.choose("read")
	run = await reload()
	expect_heard(["asked for see_carvings"], "one that a Response Option led to")
	run.check.answer(false)
	expect_heard(["cave at mouth"], "the game hasn't had the Passage since it was loaded")

	run.choose("enter")
	run.check.answer(false)
	run = await reload()
	expect_heard(["asked for grab_root"], "halfway through several")
	expect(run.passage.id, "mouth", "still at the one before")
	run.check.answer(true)
	expect(led_to(run.passage), [["keep_balance", false], ["grab_root", true]], "what led there")


func test_saving_while_a_signal_after_a_check_arrives() -> void:
	var run := await at_the_ledge()
	var saved := [{}]
	Discologue.signal_emitted.connect(func(_name, _fields, _run): saved[0] = Discologue.save_data(), CONNECT_ONE_SHOT)
	run.check.answer(false)
	expect(Discologue.load_data(saved[0]), true, "loaded")
	await get_tree().process_frame
	run = Discologue.get_run(CAVE)
	expect([run.check.name, run.passage.id, Discologue.get_value(CAVE_STATE.FALLS)], ["grab_root", "mouth", 1.0], "it goes on from there")
	run.check.answer(false)
	expect(run.has_ended(), true, "and still knows where it has been")


## The names of those with a Check Lock, in all Conversations.
func locked_checks() -> Array:
	var locked := []
	for conversation in (DiscoState.Conversations as GDScript).get_script_constant_map().values():
		var checks = conversation.get_script_constant_map().get("Checks")
		var constants: Dictionary = checks.get_script_constant_map() if checks else {}
		for name in constants:
			if Discologue.is_check_locked(constants[name]):
				locked.append(String(name))
	return locked


func test_locking_groups_of_checks() -> void:
	const ALL = [
		"FEEL_DRAFT", "GRAB_ROOT", "HEAR_WATER", "KEEP_BALANCE", "SEE_CARVINGS", "FORCE_DOOR", "LISTEN", "RECOGNIZE_HER", "FIND_FOOTING", "SEE_BOTTOM",
		"KICK_DOOR", "PEEK", "PRY_DOOR", "RECALL_CODE",
	]
	expect(locked_checks(), [], "at first")
	expect(Discologue.get_runs().size(), 0, "none of their Conversations is going on")
	expect(Discologue.lock_check(FORCE_DOOR), true, "one")
	expect(locked_checks(), ["FORCE_DOOR"], "one")
	expect(Discologue.unlock_check(FORCE_DOOR), true, "one again")
	expect(locked_checks(), [], "one again")
	expect(Discologue.lock_checks_in(DiscoState.Conversations.gate.Id), true, "a Conversation")
	expect(locked_checks(), ["FORCE_DOOR", "LISTEN"], "a Conversation")
	expect(Discologue.lock_checks_of(DiscoState.Voices.vigor.Id), true, "a Voice")
	expect(locked_checks(), ["FORCE_DOOR", "LISTEN", "KICK_DOOR", "PRY_DOOR"], "a Voice")
	expect(Discologue.unlock_checks_in(DiscoState.Conversations.gate.Id), true, "a Conversation again")
	expect(locked_checks(), ["KICK_DOOR", "PRY_DOOR"], "a Conversation again")
	Discologue.lock_all_checks()
	expect(locked_checks(), ALL, "all")
	expect(Discologue.unlock_checks_of(DiscoState.Voices.observation.Id), true, "a Voice again")
	expect(locked_checks(), ["FORCE_DOOR", "LISTEN", "KICK_DOOR", "PRY_DOOR", "RECALL_CODE"], "a Voice again")
	Discologue.unlock_check(FORCE_DOOR)
	expect(locked_checks(), ["LISTEN", "KICK_DOOR", "PRY_DOOR", "RECALL_CODE"], "one of those that were locked together")
	Discologue.unlock_all_checks()
	expect(locked_checks(), [], "all again")
	expect(Discologue.lock_checks_of("4"), true, "a Voice that was deleted, which a Check still has")
	expect(locked_checks(), ["RECALL_CODE"], "a Voice that was deleted")
	Discologue.unlock_all_checks()
	Discologue.lock_all_checks()
	Discologue.reset()
	expect(locked_checks(), [], "a new playthrough")


func test_locking_what_does_not_exist() -> void:
	expect(Discologue.lock_check("nope"), false, "locking")
	expect(Discologue.unlock_check("nope"), false, "unlocking")
	expect(Discologue.is_check_locked("nope"), false, "looking")
	expect(Discologue.lock_checks_in("nope"), false, "no such Conversation")
	expect(Discologue.unlock_checks_in("nope"), false, "no such Conversation")
	expect(Discologue.lock_checks_of("nope"), false, "no such Voice")
	expect(Discologue.unlock_checks_of("nope"), false, "no such Voice")
	expect(Discologue.save_data().locked_checks, [], "nothing changed")
	var errors := listen()
	expect(Discologue.lock_checks_in(DiscoState.Conversations.pier.Id), true, "a Conversation without any")
	expect(Discologue.lock_checks_of(DiscoState.Voices.guard1.Id), true, "a Voice that none of them has")
	expect(locked_checks(), [], "nothing to lock")
	OS.remove_logger(errors)
	expect(errors.heard, [], "none of these is a mistake")


func test_locking_follows_on_screen_at_once() -> void:
	var run := at_the_door()
	Discologue.lock_check(FORCE_DOOR)
	expect_heard(["gate offers []"], "locked")
	expect([run.passage.options[0].id, run.passage.options[0].is_locked, run.passage.is_stuck], ["force", true, true], "locked")
	expect(run.choose("force"), false, "choosing it")
	Discologue.lock_check(FORCE_DOOR)
	Discologue.lock_check(CAVE_CHECKS.GRAB_ROOT)
	expect_heard([], "nothing that matters to an option")
	Discologue.unlock_check(FORCE_DOOR)
	expect_heard(["gate offers " + str(["force"])], "unlocked")
	Discologue.set_value(TRUST, 50)
	heard.clear()
	Discologue.lock_all_checks()
	expect_heard(["gate offers " + str(["knock"])], "all of them")


func test_locking_several_on_screen_changes_it_once() -> void:
	Discologue.lock_check(VAULT_CHECKS.PEEK)
	Discologue.start(VAULT)
	await get_tree().process_frame
	heard.clear()
	Discologue.lock_checks_of(DiscoState.Voices.vigor.Id)
	expect_heard(["vault offers " + str(["cover"])], "two at once")
	Discologue.unlock_checks_of(DiscoState.Voices.vigor.Id)
	expect_heard(["vault offers " + str(["pry", "kick", "cover"])], "two at once again")


func test_locking_the_one_that_waits_for_its_answer() -> void:
	var run := at_the_door()
	run.choose("force")
	heard.clear()
	Discologue.lock_check(FORCE_DOOR)
	expect_heard([], "it stays asked")
	expect(run.check.answer(false), true, "answered")
	expect_heard(["20 = 1.0", "bruised " + str({}), "gate at door"], "what follows")
	expect([Discologue.get_check_result(FORCE_DOOR), available(run.passage)], [false, []], "it can't be tried again")
	# After loading too.
	Discologue.unlock_check(FORCE_DOOR)
	run.choose("force")
	Discologue.lock_check(FORCE_DOOR)
	Discologue.load_data(JSON.parse_string(JSON.stringify(Discologue.save_data())))
	await get_tree().process_frame
	run = Discologue.get_run(GATE)
	expect([run.check.name, run.check.answer(true), run.passage.id], ["force_door", true, "last"], "it's asked again")
	expect(Discologue.is_check_locked(FORCE_DOOR), true, "and still locked")


func test_locking_when_the_game_gets_a_signal() -> void:
	var run := at_the_door()
	Discologue.signal_emitted.connect(func(_name, _fields, _run): Discologue.lock_check(FORCE_DOOR), CONNECT_ONE_SHOT)
	run.choose("force")
	expect_heard(
		["20 = 3.0", "braced " + str({}), "20 = 1.0", "bruised " + str({}), "gate at door"], "on the way to it, which makes it fail"
	)
	expect([available(run.passage), Discologue.get_check_result(FORCE_DOOR)], [[], null], "it wasn't attempted")

	Discologue.reset()
	run = await at_the_ledge()
	Discologue.signal_emitted.connect(func(_name, _fields, _run): Discologue.lock_check(CAVE_CHECKS.GRAB_ROOT), CONNECT_ONE_SHOT)
	heard.clear()
	run.check.answer(false)
	expect_heard(["41 = 1.0", "slipped " + str({}), "cave ended"], "the next one goes the way of failure, round to the first")
	expect([run.has_ended(), Discologue.get_check_result(CAVE_CHECKS.GRAB_ROOT)], [true, null], "it wasn't attempted")


func test_locking_before_anything_arrived() -> void:
	heard.clear()
	var run := Discologue.start(CAVE)
	Discologue.lock_check(CAVE_CHECKS.FEEL_DRAFT)
	await get_tree().process_frame
	expect_heard(["cave started", "cave at dark"], "the way of failure, without asking")
	expect([led_to(run.passage), Discologue.get_check_result(CAVE_CHECKS.FEEL_DRAFT)], [[], null], "nothing was attempted")

	Discologue.reset()
	Discologue.lock_check(CAVE_CHECKS.FEEL_DRAFT)
	run = Discologue.start(CAVE)
	Discologue.unlock_check(CAVE_CHECKS.FEEL_DRAFT)
	await get_tree().process_frame
	expect(run.check.name, "feel_draft", "the other way round")


func test_once_only_and_what_depends_on_a_result() -> void:
	var run := await begin(VAULT)
	expect(available(run.passage), ["pry", "kick", "peek", "cover"], "at first")
	run.choose("pry")
	expect(Discologue.is_check_locked(VAULT_CHECKS.PRY_DOOR), false, "not before it was attempted")
	var locked := []
	Discologue.signal_emitted.connect(
		func(_name, _fields, _run): locked.append(Discologue.is_check_locked(VAULT_CHECKS.PRY_DOOR)), CONNECT_ONE_SHOT
	)
	run.check.answer(false)
	expect(locked, [true], "before the game gets its Signals")
	expect(available(run.passage), ["kick", "peek", "sigh", "cover"], "it failed")
	for unlock in [
		Discologue.unlock_check.bind(VAULT_CHECKS.PRY_DOOR), Discologue.unlock_checks_in.bind(DiscoState.Conversations.vault.Id),
		Discologue.unlock_checks_of.bind(DiscoState.Voices.vigor.Id), Discologue.unlock_all_checks,
	]:
		unlock.call()
		expect(available(run.passage), ["kick", "peek", "sigh", "cover"], "no other attempt after " + unlock.get_method())
		expect(Discologue.is_check_locked(VAULT_CHECKS.PRY_DOOR), true, "nor does it say so after " + unlock.get_method())
	expect(Discologue.load_data(JSON.parse_string(JSON.stringify(Discologue.save_data()))), true, "loaded")
	run = Discologue.get_run(VAULT)
	expect(available(run.passage), ["kick", "peek", "sigh", "cover"], "nor in a saved game")
	heard.clear()
	run.choose("cover")
	expect_heard(["vault at vault", "vault offers " + str(["kick", "sigh", "cover"])], "the Passage first, which it hasn't had since it was loaded")
	expect([Discologue.is_check_locked(VAULT_CHECKS.PEEK), available(run.passage)], [true, ["kick", "sigh", "cover"]], "a writer can lock too")


func test_saving_check_locks() -> void:
	Discologue.lock_checks_of(DiscoState.Voices.vigor.Id)
	at_the_door()
	var saved := JSON.stringify(Discologue.save_data())
	Discologue.reset()
	Discologue.lock_check(VAULT_CHECKS.PEEK)
	expect(Discologue.load_data(JSON.parse_string(saved)), true, "loaded")
	expect(locked_checks(), ["FORCE_DOOR", "KICK_DOOR", "PRY_DOOR"], "locked")
	var run := Discologue.get_run(GATE)
	expect(available(run.passage), [], "on screen")
	run.end()
	run = at_the_door()
	expect(available(run.passage), [], "after starting it again")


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


## Two that go on at once, at Response Options with Checks that take vigor.
func at_two_doors() -> Array[DiscoRun]:
	Discologue.lock_check(VAULT_CHECKS.PEEK)
	var runs: Array[DiscoRun] = [at_the_door(), Discologue.start(VAULT)]
	await get_tree().process_frame
	heard.clear()
	return runs


func test_every_conversation_is_up_to_date_when_the_game_hears_of_a_change() -> void:
	var runs := await at_two_doors()
	var seen := []
	runs[0].options_changed.connect(func(_passage): seen.append(available(runs[1].passage)), CONNECT_ONE_SHOT)
	Discologue.lock_checks_of(DiscoState.Voices.vigor.Id)
	expect(seen, [["cover"]], "the other one")
	expect_heard(["gate offers []", "vault offers " + str(["cover"])], "each once")
	Discologue.value_changed.connect(func(_id, _value): seen.append(available(runs[0].passage)), CONNECT_ONE_SHOT)
	Discologue.set_value(TRUST, 50)
	expect(seen, [["cover"], ["knock"]], "when a value changed")
	expect_heard(["20 = 50.0", "gate offers " + str(["knock"])], "the value first")


func test_the_game_can_do_anything_when_it_hears_of_one_of_several() -> void:
	const VIGOR = DiscoState.Voices.vigor.Id
	var runs := await at_two_doors()
	var on_first := func(do: Callable): runs[0].options_changed.connect(func(_passage): do.call(), CONNECT_ONE_SHOT)
	on_first.call(func(): Discologue.unlock_check(VAULT_CHECKS.KICK_DOOR))
	Discologue.lock_checks_of(VIGOR)
	expect_heard(["gate offers []", "vault offers " + str(["kick", "cover"])], "changing it again")
	on_first.call(func(): expect(runs[1].choose("pry"), true, "it's up to date"))
	Discologue.unlock_checks_of(VIGOR)
	expect_heard(
		["gate offers " + str(["force"]), "vault offers " + str(["pry", "kick", "cover"]), "asked for pry_door"], "choosing in the other"
	)
	runs[1].check.answer(false)
	heard.clear()
	on_first.call(func(): runs[1].go_to("last"))
	Discologue.lock_checks_of(VIGOR)
	expect_heard(["gate offers []", "vault at last"], "sending the other elsewhere")
	runs[1].go_to("vault")
	heard.clear()
	on_first.call(func(): runs[1].end())
	Discologue.unlock_checks_of(VIGOR)
	expect_heard(["gate offers " + str(["force"]), "vault ended"], "ending the other")

	runs = await at_two_doors_again()
	on_first = func(do: Callable): runs[0].options_changed.connect(func(_passage): do.call(), CONNECT_ONE_SHOT)
	on_first.call(func(): Discologue.reset())
	Discologue.lock_checks_of(VIGOR)
	expect_heard(["gate offers []", "gate ended", "vault ended"], "a new playthrough")


func at_two_doors_again() -> Array[DiscoRun]:
	Discologue.reset()
	return await at_two_doors()


func test_values_of_a_conversation_that_is_not_going_on() -> void:
	Discologue.set_value(DiscoState.Conversations.pier.TIDE, "high")
	Discologue.set_value(DiscoState.Conversations.gate.ASKED, true)
	expect(Discologue.get_value(DiscoState.Conversations.pier.TIDE), "high", "kept")
	Discologue.start(GATE)
	expect(Discologue.get_value(DiscoState.Conversations.gate.ASKED), false, "Auto-reset")
	Discologue.start(PIER)
	expect(Discologue.get_value(DiscoState.Conversations.pier.TIDE), "high", "not Auto-reset")


func test_a_deleted_node() -> void:
	var run := await begin(GATE)
	heard.clear()
	expect(run.choose("lost"), true, "chosen")
	expect_heard(["gate lost"], "told")
	expect([run.is_missing(), run.has_ended()], [true, false], "still paused")
	expect([run.passage.id, run.passage.options, run.passage.is_last], ["gate", [], false], "what was said last")
	expect(run.choose("lie"), false, "nothing to choose")
	expect(run.go_to("last"), true, "the game sends it elsewhere")
	expect([run.is_missing(), run.passage.id], [false, "last"], "there")


## After a first visit, in which the player recognizes her or not.
func back_at_the_hub(recognized: bool) -> DiscoRun:
	var run := await begin(HUB)
	run.check.answer(recognized)
	run.choose("leave")
	heard.clear()
	return Discologue.start(HUB)


func test_a_conversation_begins_differently_the_next_time() -> void:
	for recognized in [true, false]:
		Discologue.reset()
		var run := await begin(HUB)
		expect(run.check.name, "recognize_her", "the first visit")
		run.check.answer(recognized)
		expect(run.passage.text, "It's you, isn't it?" if recognized else "Can I help you?", "how it went")
		var offered := ids(run.passage.options)
		run.choose("leave")
		run = await begin(HUB)
		expect(run.passage.text, "Anything for you." if recognized else "Anything else?", "the next visit")
		expect(ids(run.passage.options), offered, "with the same options")


func test_where_it_begins_is_decided_at_the_end_of_the_frame() -> void:
	var run := await back_at_the_hub(false)
	Discologue.set_value(HUB_STATE.EVICTED, true)
	await get_tree().process_frame
	expect_heard(["hub started", "44 = true", "hub at street"], "soon enough")
	run.end()
	Discologue.set_value(HUB_STATE.EVICTED, false)
	run = await begin(HUB)
	Discologue.set_value(HUB_STATE.EVICTED, true)
	expect(run.passage.id, "else", "too late for this time")


func test_a_line_that_differs_each_time() -> void:
	var run := await back_at_the_hub(false)
	await get_tree().process_frame
	expect(run.passage.text, "Anything else?", "the first time")
	run = await reload(HUB)
	expect([run.passage.text, ids(run.passage.options)], ["Anything else?", ["ask", "wait", "leave"]], "loading isn't coming back")
	run.choose("ask")
	expect([run.passage.text, ids(run.passage.options)], ["Still here?", ["ask", "wait", "leave"]], "the second time, which a saved game counts")
	run.choose("ask")
	expect(run.passage.text, "Still here?", "it stays at the last")
	Discologue.set_value(HUB_STATE.RAIN, true)
	expect(run.passage.text, "Still here?", "the player is reading it")
	run.choose("ask")
	expect(run.passage.text, "You're dripping.", "by what the values are when it gets there")
	Discologue.reset()
	run = await back_at_the_hub(false)
	await get_tree().process_frame
	expect(run.passage.text, "Anything else?", "a new playthrough")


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
	await get_tree().process_frame
	expect(Discologue.get_run(GATE).passage.id, "after", "the choice isn't there to be made again")


func test_saved_games_that_no_longer_fit() -> void:
	var data := {
		"version": 3,
		"values": {TRUST: "text", "gone": 1},
		"check_results": {"gone": true},
		"locked_checks": ["gone"],
		"visits": {"gone": 2},
		"conversations": {"10": {"at": "deleted", "line": "deleted", "led_here": [{"check": "gone", "succeeded": true}]}, "99": {"at": "x"}},
	}
	heard.clear()
	expect(Discologue.load_data(data), true, "loaded")
	expect(Discologue.get_value(TRUST), 1.0, "a value that no longer fits")
	expect(Discologue.get_runs().size(), 1, "a Conversation that's gone")
	await get_tree().process_frame
	expect_heard(["gate started", "gate lost"], "a Node that's gone")
	expect(Discologue.get_run(GATE).passage, null, "nothing is left of it")
	var bad := func(change: Dictionary): expect(Discologue.load_data(data.merged(change, true)), false, str(change))
	# From before Conversations had Nodes of other kinds than Passages.
	bad.call({"version": 2})
	bad.call({"version": 4})
	bad.call({"values": []})
	bad.call({"check_results": {"30": "yes"}})
	bad.call({"locked_checks": {"30": true}})
	bad.call({"locked_checks": null})
	bad.call({"locked_checks": ["30", null]})
	bad.call({"locked_checks": [30.0]})
	bad.call({"visits": null})
	bad.call({"visits": {"small_talk": -1}})
	bad.call({"visits": {"small_talk": "twice"}})
	bad.call({"conversations": {"10": "gate"}})
	bad.call({"conversations": {"10": {"line": "gate"}}})
	bad.call({"conversations": {"10": {"at": "gate", "toward": "last"}}})
	bad.call({"conversations": {"10": {"at": "gate", "led_here": [{"check": "30"}]}}})
	bad.call({"conversations": {"10": {"at": "gate", "passed": [30.0]}}})
	expect(Discologue.load_data({}), false, "empty")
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


func test_another_playthrough_that_begins_while_the_game_hears_of_a_choice() -> void:
	const ASKED = DiscoState.Conversations.gate.ASKED
	var paid := ["paid " + str({}), "looked_away " + str({})]
	# With a trust of 5, which it takes to bribe.
	Discologue.set_value(TRUST, 5)
	var saved := Discologue.save_data()
	var on_signal := func(do: Callable): Discologue.signal_emitted.connect(func(_name, _fields, _run): do.call(), CONNECT_ONE_SHOT)
	var bribe := func() -> DiscoRun:
		Discologue.load_data(saved)
		var run := Discologue.start(GATE)
		run.go_to("gate")
		heard.clear()
		run.choose("bribe")
		return run

	on_signal.call(func(): Discologue.reset())
	bribe.call()
	expect_heard([paid[0], "gate ended", "20 = 1.0"], "a reset")
	on_signal.call(func(): Discologue.load_data(saved))
	bribe.call()
	expect_heard([paid[0], "gate ended"], "a saved game")
	on_signal.call(func():
		Discologue.get_run(GATE).end()
		Discologue.reset()
		Discologue.start(GATE))
	bribe.call()
	expect_heard([paid[0], "gate ended", "20 = 1.0", "gate started"], "starting again")
	on_signal.call(func(): Discologue.get_run(GATE).end())
	bribe.call()
	expect_heard([paid[0], "gate ended", paid[1]], "only ending it")

	Discologue.reset()
	var run := Discologue.start(GATE)
	await get_tree().process_frame
	heard.clear()
	Discologue.value_changed.connect(func(_id, _value): Discologue.reset(), CONNECT_ONE_SHOT)
	run.choose("lie")
	expect_heard(["20 = 3.0", "gate ended", "20 = 1.0", "22 = false"], "a reset when it hears of a value")
	expect(Discologue.get_value(ASKED), false, "as at the start")


func test_a_value_that_the_game_changes_again_before_it_hears_of_it() -> void:
	const ASKED = DiscoState.Conversations.gate.ASKED
	var run := Discologue.start(GATE)
	await get_tree().process_frame
	heard.clear()
	Discologue.value_changed.connect(func(_id, _value): Discologue.set_value(ASKED, false), CONNECT_ONE_SHOT)
	run.choose("lie")
	expect(heard.slice(0, 3), ["20 = 3.0", "22 = false", "lied " + str({"to": "guard", "times": 1.0})], "only what it is now")


func test_conversations_that_start_when_others_end() -> void:
	const NOTHING: Array[String] = []
	# As a game does that has one after the other. The second starts the first again.
	var chain := func(run: DiscoRun):
		# With the run itself in the function, they'd keep each other in memory.
		var other := PIER if run.conversation == GATE else GATE
		run.ended.connect(func(): Discologue.start(other))
	Discologue.conversation_started.connect(chain)
	Discologue.start(PIER)
	await get_tree().process_frame
	var saved := Discologue.save_data()
	heard.clear()

	Discologue.reset()
	expect_heard(["pier ended", "gate started", "gate ended", "pier started"], "a reset ends each once")
	expect(Discologue.get_runs().size(), 0, "and leaves none")
	await get_tree().process_frame
	expect_heard(NOTHING, "nothing of them comes later")

	Discologue.start(GATE)
	heard.clear()
	Discologue.load_data(saved)
	expect_heard(["gate ended", "pier started", "pier ended", "gate started", "pier started"], "a saved game")
	expect(Discologue.get_runs().map(func(run): return run.conversation), [PIER], "has only its own")
	await get_tree().process_frame
	expect_heard(["pier at gate"], "which arrives once")

	Discologue.conversation_started.disconnect(chain)
	Discologue.reset()


func test_a_conversation_that_starts_when_the_game_hears_of_a_value() -> void:
	Discologue.set_value(TRUST, 5)
	Discologue.start(GATE)
	await get_tree().process_frame
	var saved := Discologue.save_data()
	Discologue.reset()
	heard.clear()
	Discologue.value_changed.connect(func(_id, _value): Discologue.start(GATE), CONNECT_ONE_SHOT)
	Discologue.load_data(saved)
	expect_heard(["20 = 5.0", "gate started", "gate ended", "gate started"], "the saved one counts")
	expect(Discologue.get_runs().size(), 1, "and is the only one")

	const ASKED = DiscoState.Conversations.gate.ASKED
	Discologue.reset()
	Discologue.set_value(ASKED, true)
	heard.clear()
	Discologue.value_changed.connect(func(_id, _value): Discologue.start(GATE), CONNECT_ONE_SHOT)
	expect(Discologue.start(GATE), null, "it already goes on")
	expect_heard(["22 = false", "gate started"], "an Auto-reset")


func test_another_playthrough_that_begins_while_a_saved_game_is_loaded() -> void:
	Discologue.start(PIER)
	Discologue.set_value(TRUST, 5)
	var other := Discologue.save_data()
	Discologue.start(GATE)
	Discologue.set_value(TRUST, 7)
	var saved := Discologue.save_data()
	var identifiers := func() -> Array: return Discologue.get_runs().map(func(run): return run.conversation.identifier)

	for signal_name: String in ["value_changed", "conversation_started"]:
		Discologue.reset()
		Discologue.connect(signal_name, func(_a, _b = null): Discologue.reset(), CONNECT_ONE_SHOT)
		Discologue.load_data(saved)
		expect([Discologue.get_value(TRUST), identifiers.call()], [1.0, []], "a reset at " + signal_name)
		Discologue.reset()
		Discologue.connect(signal_name, func(_a, _b = null): Discologue.load_data(other), CONNECT_ONE_SHOT)
		Discologue.load_data(saved)
		expect([Discologue.get_value(TRUST), identifiers.call()], [5.0, ["pier"]], "another saved game at " + signal_name)

	Discologue.start(GATE).ended.connect(func(): Discologue.load_data(other), CONNECT_ONE_SHOT)
	Discologue.load_data(saved)
	expect([Discologue.get_value(TRUST), identifiers.call()], [5.0, ["pier"]], "another saved game when one ends")


func test_signals_of_a_conversation_that_starts_in_a_new_playthrough() -> void:
	Discologue.set_value(TRUST, 5)
	var saved := Discologue.save_data()
	Discologue.reset()
	Discologue.value_changed.connect(func(_id, _value): Discologue.start(GATE).go_to("gate"), CONNECT_ONE_SHOT)
	Discologue.load_data(saved)
	heard.clear()
	Discologue.get_run(GATE).choose("bribe")
	expect(heard.slice(0, 2), ["paid " + str({}), "looked_away " + str({})], "all of them arrive")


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
	expect((await begin(conversation)).passage.text, "Not in the discologue folder.", "plays")


## One of the playthroughs' Conversations.
func from_playthroughs(file: String) -> DiscoConversation:
	var folder := ProjectSettings.globalize_path("res://").path_join("../playthroughs")
	var scene: Dictionary = JSON.parse_string(FileAccess.get_file_as_string(folder.path_join(file + ".json"))).scene
	scene.schemaVersion = int(scene.schemaVersion)
	var path := "user://plugin-%s.disco" % file
	FileAccess.open(path, FileAccess.WRITE).store_string(JSON.stringify(scene, "", true, true))
	return ResourceLoader.load(path, "", ResourceLoader.CACHE_MODE_IGNORE)


func test_a_line_arrives_once_with_what_comes_along() -> void:
	heard.clear()
	var run := await begin(from_playthroughs("coming-along"))
	expect(heard.slice(2), [
		"rang " + str({}), "coming_along at hello"
	], "the Effect first, and no options_changed")
	expect(available(run.passage).size(), 9, "the options came with it")
	heard.clear()
	run.choose("between")
	expect_heard(["coming_along at before"], "what comes between two lines waits")
	expect(run.passage.is_continuing, true, "for the player")


func test_a_secret_check_after_a_line() -> void:
	var conversation := from_playthroughs("secret-checks")
	heard.clear()
	var run := await begin(conversation)
	expect_heard(["secret_checks started", "asked for notice"], "before the line arrives")
	expect([run.check.secret, run.passage.id, run.passage.options, run.passage.is_continuing], [true, "gate", [], false], "the line is known already")
	for frame in 2:
		await get_tree().process_frame
	expect_heard([], "it waits")
	run.check.answer(false)
	expect_heard(["secret_checks at gate"], "only the line, when it failed")
	expect([run.passage.checks, available(run.passage)], [[], ["ask", "hidden-ask", "push", "leave", "pry"]], "nothing tells")
	expect(run.passage.options[0].check, null, "nor that another one is ahead")
	expect(run.passage.options[2].check != null, true, "unlike one that isn't secret")

	Discologue.reset()
	Discologue.check_attempted.connect(func(check): check.answer(true), CONNECT_ONE_SHOT)
	heard.clear()
	run = await begin(conversation)
	expect_heard(["secret_checks started", "asked for notice", "secret_checks at gate"], "answered right away")
	expect([run.passage.is_continuing, run.passage.checks], [true, []], "the player reads first")
	var saved := JSON.stringify(Discologue.save_data())
	run.proceed()
	expect_heard(["secret_checks at noticed"], "then what they noticed")
	expect(run.passage.checks.map(func(check): return [check.id, check.succeeded]), [["notice", true]], "and because of what")
	expect(Discologue.load_data(JSON.parse_string(saved)), true, "loaded")
