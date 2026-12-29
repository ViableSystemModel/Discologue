extends Node
## What every file with tests has.

var problems: Array[String] = []


## Compares arrays and dictionaries by what's in them, and tells an int from a float.
func expect(actual: Variant, expected: Variant, about: String) -> void:
	var same: bool = actual == null if expected == null else typeof(actual) == typeof(expected) and actual == expected
	if not same:
		problems.append("%s: expected %s, got %s" % [about, expected, actual])


func ids(options: Array) -> Array:
	return options.map(func(option): return option.id)
