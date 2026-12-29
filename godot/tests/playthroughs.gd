extends "res://tests/tests.gd"
## Plays every file in `playthroughs/`, at the root of the repository. Its README describes them.

var emitted := []


func test_playthroughs() -> void:
	Discologue.signal_emitted.connect(_on_signal)
	var folder := ProjectSettings.globalize_path("res://").path_join("../playthroughs")
	var played := 0
	for name in DirAccess.get_files_at(folder):
		if name.get_extension() != "json":
			continue
		var content: Dictionary = JSON.parse_string(FileAccess.get_file_as_string(folder.path_join(name)))
		content.scene.schemaVersion = int(content.scene.schemaVersion) # Godot reads and writes 4 as 4.0.
		var path := "user://%s.disco" % name.get_basename()
		FileAccess.open(path, FileAccess.WRITE).store_string(JSON.stringify(content.scene, "", true, true))
		var conversation: DiscoConversation = ResourceLoader.load(path, "", ResourceLoader.CACHE_MODE_IGNORE)
		for playthrough in content.playthroughs:
			_play(conversation, playthrough.steps, "%s, %s" % [name, playthrough.name])
			played += 1
	expect(played >= 15, true, "found the files")
	Discologue.signal_emitted.disconnect(_on_signal)


func _on_signal(signal_name: String, fields: Dictionary, _run: DiscoRun) -> void:
	emitted.append({"name": signal_name, "payload": fields})


func _play(conversation: DiscoConversation, steps: Array, about: String) -> void:
	Discologue.reset()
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
				worked = run.go_to(step.passage)
			"choose":
				worked = run.choose(step.option)
			"set":
				worked = Discologue.set_value(step.variable, step.value)
		var label := "%s, step %d (%s)" % [about, index + 1, step.do]
		expect(worked, not expected.has("refused"), label)
		_check(run, expected, label)


func _check(run: DiscoRun, expected: Dictionary, label: String) -> void:
	var passage := run.passage
	var standing := "open"
	if run.has_ended() or (passage and passage.is_last):
		standing = "ended"
	elif run.is_missing():
		standing = "missing"
	elif passage.is_stuck:
		standing = "stuck"
	if expected.has("standing"):
		expect(standing, expected.standing, label)
	if expected.has("passage") and standing != "missing":
		expect(passage.id if passage else null, expected.passage, label + " passage")
	var shown: Array = passage.options if passage else []
	if expected.has("available"):
		expect(ids(shown.filter(func(option): return not option.is_locked)), expected.available, label + " available")
	if expected.has("locked"):
		expect(ids(shown.filter(func(option): return option.is_locked)), expected.locked, label + " locked")
	if expected.has("hidden"):
		expect(ids(passage.hidden_options) if passage else [], expected.hidden, label + " hidden")
	for id in expected.get("values", {}):
		expect(Discologue.get_value(id), expected.values[id], "%s %s" % [label, id])
	if expected.has("emits"):
		expect(emitted, expected.emits, label + " emits")
