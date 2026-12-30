# Made by the Discologue plugin from the files in this folder. Changes to it are lost.
class_name DiscoState


const Game = _Game
const Voices = _Voices
const Conversations = _Conversations


class _Game:
	const BELIEVED = "21"


class _Voices:
	const guard1 = _Voice_guard1


class _Voice_guard1:
	## Of the player.
	const TRUST = "20"


class _Conversations:
	const gate = _Conversation_gate
	const pier = _Conversation_pier


class _Conversation_gate:
	const ASKED = "22"
	const Checks = _Checks_gate
	const MOOD = "23"


class _Checks_gate:
	const FORCE_DOOR = "30"
	const LISTEN = "31"


class _Conversation_pier:
	const TIDE = "24"
