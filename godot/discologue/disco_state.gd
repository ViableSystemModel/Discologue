# Made by the Discologue plugin from the files in this folder. Changes to it are lost.
class_name DiscoState


const Game = _Game
const Voices = _Voices
const Conversations = _Conversations


class _Game:
	const BELIEVED = "21"


class _Voices:
	const guard1 = _Voice_guard1
	const perception = _Voice_perception
	const strength = _Voice_strength


class _Voice_guard1:
	const Id = "1"
	## Of the player.
	const TRUST = "20"


class _Voice_perception:
	const Id = "3"


class _Voice_strength:
	const Id = "2"


class _Conversations:
	const cave = _Conversation_cave
	const gate = _Conversation_gate
	const pier = _Conversation_pier
	const shaft = _Conversation_shaft
	const vault = _Conversation_vault


class _Conversation_cave:
	const Checks = _Checks_cave
	const FALLS = "41"
	const Id = "12"
	const TORCH_LIT = "40"


class _Checks_cave:
	const FEEL_DRAFT = "50"
	const GRAB_ROOT = "54"
	const HEAR_WATER = "51"
	const KEEP_BALANCE = "53"
	const SEE_CARVINGS = "52"


class _Conversation_gate:
	const ASKED = "22"
	const Checks = _Checks_gate
	const Id = "10"
	const MOOD = "23"


class _Checks_gate:
	const FORCE_DOOR = "30"
	const LISTEN = "31"


class _Conversation_pier:
	const Id = "11"
	const TIDE = "24"


class _Conversation_shaft:
	const Checks = _Checks_shaft
	const Id = "13"
	const LAMP_LIT = "42"


class _Checks_shaft:
	const FIND_FOOTING = "56"
	const SEE_BOTTOM = "55"


class _Conversation_vault:
	const Checks = _Checks_vault
	const Id = "14"


class _Checks_vault:
	const KICK_DOOR = "63"
	const PEEK = "61"
	const PRY_DOOR = "60"
	const RECALL_CODE = "62"
