extends "res://tests/tests.gd"
## Plays every file in `playthroughs/`, at the root of the repository. Its README describes them.

var emitted := []
## The latest attempt at each Check, by its id.
var attempts := {}


func test_playthroughs() -> void:
	Discologue.signal_emitted.connect(_on_signal)
	Discologue.check_attempted.connect(_on_check)
	var folder := ProjectSettings.globalize_path("res://").path_join("../playthroughs")
	var played := 0
	for name in DirAccess.get_files_at(folder):
		if name.get_extension() != "json":
			continue
		var content: Dictionary = JSON.parse_string(FileAccess.get_file_as_string(folder.path_join(name)))
		content.scene.schemaVersion = int(content.scene.schemaVersion) # Godot reads and writes 7 as 7.0.
		var path := "user://%s.disco" % name.get_basename()
		FileAccess.open(path, FileAccess.WRITE).store_string(JSON.stringify(content.scene, "", true, true))
		var conversation: DiscoConversation = ResourceLoader.load(path, "", ResourceLoader.CACHE_MODE_IGNORE)
		for playthrough in content.playthroughs:
			await _play(conversation, content.scene.id, playthrough.steps, "%s, %s" % [name, playthrough.name])
			played += 1
	expect(played >= 150, true, "found the files")
	Discologue.signal_emitted.disconnect(_on_signal)
	Discologue.check_attempted.disconnect(_on_check)


func _on_signal(signal_name: String, fields: Dictionary, _run: DiscoRun) -> void:
	emitted.append({"name": signal_name, "payload": fields})


func _on_check(check: DiscoCheck) -> void:
	attempts[check.id] = check


func _play(conversation: DiscoConversation, content_id: String, steps: Array, about: String) -> void:
	Discologue.reset()
	attempts.clear()
	var run := await _start(conversation)
	for index in steps.size():
		var step: Dictionary = steps[index]
		var expected: Dictionary = step.get("expect", {})
		var worked := true
		emitted.clear()
		match step.do:
			"start":
				Discologue.reset()
				run = await _start(conversation)
			"startAgain":
				run.end()
				run = await _start(conversation)
			"startAt":
				# A game can't do that once it was asked for a Check, or after the end. But it can load.
				var can_load := run.check != null or run.has_ended()
				worked = run.go_to(step.passage)
				if can_load and not worked:
					worked = true
					var place := {"passage": step.passage, "on_the_way": true}
					if run.passage:
						place.before = run.passage.id
					var saved := Discologue.save_data()
					saved.conversations = {content_id: place}
					run = await _load(saved, conversation)
			"loadOld":
				var saved := Discologue.save_data()
				run = await _load({"version": 1, "values": saved.values, "conversations": {content_id: step.passage}}, conversation)
			"choose":
				worked = run.choose(step.option)
			"proceed":
				worked = run.proceed()
			"set":
				worked = Discologue.set_value(step.variable, step.value)
			"answer":
				worked = attempts.has(step.check) and attempts[step.check].answer(step.succeeded)
			"lock":
				if step.check == "gone-check":
					# A game can't do that to a deleted one, but a writer may have deleted it since.
					var saved := Discologue.save_data()
					saved.locked_checks.append(step.check)
					run = await _load(saved, conversation)
				else:
					worked = Discologue.lock_check(step.check)
			"unlock":
				worked = Discologue.unlock_check(step.check)
			"reload":
				run = await _load(JSON.parse_string(JSON.stringify(Discologue.save_data())), conversation)
		var label := "%s, step %d (%s)" % [about, index + 1, step.do]
		expect(worked, not expected.has("refused"), label)
		_check(run, expected, label)


## Until the game has had the first Passage or Check.
func _start(conversation: DiscoConversation) -> DiscoRun:
	var run := Discologue.start(conversation)
	await get_tree().process_frame
	return run


func _load(saved: Dictionary, conversation: DiscoConversation) -> DiscoRun:
	Discologue.load_data(saved)
	var run := Discologue.get_run(conversation)
	await get_tree().process_frame
	return run


func _check(run: DiscoRun, expected: Dictionary, label: String) -> void:
	var passage := run.passage
	var standing := "open"
	if run.has_ended() or (passage and passage.is_last):
		standing = "ended"
	elif run.check:
		standing = "waiting"
	elif run.is_missing():
		standing = "missing"
	elif passage.is_stuck:
		standing = "stuck"
	elif passage.is_continuing:
		standing = "continue"
	if expected.has("standing"):
		expect(standing, expected.standing, label)
	if expected.has("passage") and standing != "missing":
		expect(passage.id if passage else null, expected.passage, label + " passage")
	if expected.has("text"):
		expect(passage.text if passage else null, expected.text, label + " text")
	if expected.has("reachedBy"):
		var by := Array(passage.checks).map(func(check): return {"check": check.id, "succeeded": check.succeeded}) if passage else []
		expect(by, expected.reachedBy, label + " reached by")
	if expected.has("asks"):
		var check := run.check
		var asked = {
			"check": check.id,
			"name": check.name,
			"voice": check.voice.id if check.voice else null,
			"difficulty": check.difficulty,
			"passive": check.is_passive,
		} if check else null
		expect(asked, expected.asks, label + " asks")
	var shown: Array = passage.options if passage else []
	if expected.has("available"):
		expect(ids(shown.filter(func(option): return not option.is_locked)), expected.available, label + " available")
	if expected.has("locked"):
		expect(ids(shown.filter(func(option): return option.is_locked)), expected.locked, label + " locked")
	if expected.has("hidden"):
		expect(ids(passage.hidden_options) if passage else [], expected.hidden, label + " hidden")
	for id in expected.get("values", {}):
		expect(Discologue.get_value(id), expected.values[id], "%s %s" % [label, id])
	for id in expected.get("results", {}):
		expect(Discologue.get_check_result(id), expected.results[id], "%s result of %s" % [label, id])
	for id in expected.get("checkLocks", {}):
		# Also of a deleted one, which `is_check_locked` doesn't know.
		expect(id in Discologue.save_data().locked_checks, expected.checkLocks[id], "%s lock of %s" % [label, id])
	if expected.has("emits"):
		expect(emitted, expected.emits, label + " emits")
