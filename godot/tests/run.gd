extends SceneTree
## Run with `./discocli check-godot`. Each function that starts with `test_` is a test, in the files
## listed here.

const FILES = ["res://tests/playthroughs.gd", "res://tests/plugin.gd"]


## A mistake in a script only ends the function it's in, which would look as if the test passed.
class Mistakes extends Logger:
	var count := 0

	func _log_error(_function, _file, _line, _code, _rationale, _notify, type: int, _backtraces) -> void:
		if type == ERROR_TYPE_SCRIPT:
			count += 1


func _initialize() -> void:
	# Autoloads and singletons are only ready from the first frame.
	await process_frame
	var mistakes := Mistakes.new()
	OS.add_logger(mistakes)
	var failed := 0
	var passed := 0
	for path in FILES:
		var tests: Node = load(path).new()
		root.add_child(tests)
		for method in tests.get_method_list():
			if not method.name.begins_with("test_"):
				continue
			Discologue.reset()
			tests.problems.clear()
			mistakes.count = 0
			await tests.call(method.name)
			if mistakes.count:
				tests.problems.append("There's a mistake in a script, see above.")
			for problem in tests.problems:
				print("  ", problem)
			print("FAILED " if tests.problems else "ok ", method.name)
			if tests.problems:
				failed += 1
			else:
				passed += 1
		tests.queue_free()
	# Quitting with this still connected has to go well too.
	Discologue.value_changed.connect(func(_id, _value): pass)
	print("%d passed, %d failed" % [passed, failed])
	quit(1 if failed or passed < 10 else 0)
