extends "res://tests/tests.gd"
## Plays every file in `playthroughs/`, at the root of the repository. Its README describes them.

var emitted := []
## The latest attempt at each Skill Check, by its id.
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
		content.scene.schemaVersion = int(content.scene.schemaVersion) # Godot reads and writes 5 as 5.0.
		var path := "user://%s.disco" % name.get_basename()
		FileAccess.open(path, FileAccess.WRITE).store_string(JSON.stringify(content.scene, "", true, true))
		var conversation: DiscoConversation = ResourceLoader.load(path, "", ResourceLoader.CACHE_MODE_IGNORE)
		for playthrough in content.playthroughs:
			_play(conversation, playthrough.steps, "%s, %s" % [name, playthrough.name])
			played += 1
	expect(played >= 36, true, "found the files")
	Discologue.signal_emitted.disconnect(_on_signal)
	Discologue.check_attempted.disconnect(_on_check)


func _on_signal(signal_name: String, fields: Dictionary, _run: DiscoRun) -> void:
	emitted.append({"name": signal_name, "payload": fields})


func _on_check(check: DiscoCheck) -> void:
	attempts[check.id] = check


func _play(conversation: DiscoConversation, steps: Array, about: String) -> void:
	Discologue.reset()
	attempts.clear()
	var run := Discologue.start(conversation)
	for index in steps.size():
		var step: Dictionary = steps[index]
		var expected: Dictionary = step.get("expect", {})
		var worked := true
		emitted.clear()
		match step.do:
			"start":
				Discologue.reset()
				run = Discologue.start(conversation)
			"startAgain":
				run.end()
				run = Discologue.start(conversation)
			"startAt":
				var waited := run.check != null
				worked = run.go_to(step.passage) or waited
				if waited:
					expect(run.passage.id == step.passage, false, "%s: going elsewhere while it waits" % about)
					var saved := Discologue.save_data()
					saved.conversations = {saved.conversations.keys()[0]: {"passage": step.passage}}
					Discologue.load_data(saved)
					run = Discologue.get_run(conversation)
			"choose":
				worked = run.choose(step.option)
			"set":
				worked = Discologue.set_value(step.variable, step.value)
			"answer":
				worked = attempts.has(step.check) and attempts[step.check].answer(step.succeeded)
			"reload":
				Discologue.load_data(JSON.parse_string(JSON.stringify(Discologue.save_data())))
				run = Discologue.get_run(conversation)
				if run.check:
					attempts[run.check.id] = run.check
		var label := "%s, step %d (%s)" % [about, index + 1, step.do]
		expect(worked, not expected.has("refused"), label)
		_check(run, expected, label)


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
	if expected.has("standing"):
		expect(standing, expected.standing, label)
	if expected.has("passage") and standing != "missing":
		expect(passage.id if passage else null, expected.passage, label + " passage")
	if expected.has("reachedBy"):
		var by := passage.check if passage else null
		expect({"check": by.id, "succeeded": by.succeeded} if by else null, expected.reachedBy, label + " reached by")
	if expected.has("asks"):
		var check := run.check
		var asked = {"check": check.id, "name": check.name, "skill": check.skill.id, "difficulty": check.difficulty} if check else null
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
	if expected.has("emits"):
		expect(emitted, expected.emits, label + " emits")
