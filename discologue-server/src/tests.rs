//! The Access rules, checked the way the editor meets them: by calling reducers and reading views
//! as different people.

use std::time::Duration;

use spacetimedb::test_utils::{TestAuth, TestContext};
use spacetimedb::{ConnectionId, ReducerContext};

use crate::access::Access::{self, Read, Write};
use crate::conversation::*;
use crate::game::*;
use crate::presence::*;
use crate::release::*;
use crate::state_variable::*;
use crate::team::TeamRole::{Owner, Reader, Writer};
use crate::team::*;
use crate::team_invite::*;
use crate::user::{UserReadable, set_profile};
use crate::voice::*;
use crate::{AUTH_ISSUER_URL, identity_connected, identity_disconnected};

const NO_ACCESS: &str = "This Conversation doesn't exist or you don't have access to it.";
const READ_ONLY: &str = "You can read this Conversation, but not change it.";

type Outcome = Result<(), String>;

struct World(TestContext);

#[derive(Clone, Copy)]
struct Person(&'static str, u128);

const OLA: Person = Person("user_ola", 1); // Owns the Game.
const ANA: Person = Person("user_ana", 2);
const BEN: Person = Person("user_ben", 3);
const STRANGER: Person = Person("user_stranger", 4);

impl World {
    /// Everyone has signed in, and Ola has a Game, whose first Team has one Conversation.
    fn new() -> (Self, Scene) {
        let world = World(TestContext::new().unwrap());
        for person in [OLA, ANA, BEN, STRANGER] {
            world.act(person, |ctx| Ok(identity_connected(ctx))).unwrap();
        }
        world.act(OLA, |ctx| create_game(ctx, "Harbor Lights".into())).unwrap();
        let game = world.games(OLA)[0].game_id;
        let team = world.teams(OLA)[0].team_id;
        let scene = Scene { game, team, ..world.add_conversation(OLA, team, "Dockside") };
        world.edit(OLA, &scene, vec![new(OPTIONS, NodeContent::Options), option(ResponseOptionChange::Create(OPTIONS))]).unwrap();
        (world, scene)
    }

    fn auth(&self, person: Person) -> TestAuth {
        let claims = format!(r#"{{"iss":"{AUTH_ISSUER_URL}","sub":"{}","aud":[],"iat":1700000000}}"#, person.0);
        TestAuth::from_jwt_payload(claims, ConnectionId::from_u128(person.1)).unwrap()
    }

    fn act(&self, person: Person, reducer: impl FnOnce(&ReducerContext) -> Outcome) -> Outcome {
        self.0.with_reducer_tx(self.auth(person), reducer)
    }

    fn view(&self, person: Person) -> spacetimedb::ViewContext {
        self.0.view_context(self.auth(person))
    }

    fn games(&self, person: Person) -> Vec<MyGame> {
        list_my_games(&self.view(person))
    }

    fn teams(&self, person: Person) -> Vec<MyTeam> {
        list_my_teams(&self.view(person))
    }

    fn members(&self, person: Person, team: u64) -> Vec<MyTeamMember> {
        list_my_team_members(&self.view(person)).into_iter().filter(|member| member.team_id == team).collect()
    }

    fn invites(&self, person: Person) -> Vec<MyTeamInvite> {
        list_my_team_invites(&self.view(person))
    }

    fn open(&self, person: Person, conversation: u64) -> Option<MyConversation> {
        open_conversation(&self.view(person), conversation)
    }

    fn access(&self, person: Person, conversation: u64) -> Option<Access> {
        self.open(person, conversation).map(|conversation| conversation.access)
    }

    fn user_id(&self, person: Person, team: u64) -> u64 {
        self.members(person, team).into_iter().find(|member| member.is_me).expect("on the Team").user_id
    }

    fn add_team(&self, game: u64, name: &str) -> u64 {
        self.act(OLA, |ctx| create_team(ctx, game, name.into())).unwrap();
        self.teams(OLA).into_iter().find(|team| team.name == name).unwrap().team_id
    }

    fn add_conversation(&self, person: Person, team: u64, name: &str) -> Scene {
        self.act(person, |ctx| create_conversation(ctx, team, name.into())).unwrap();
        let made = list_my_conversations(&self.view(person)).into_iter().find(|made| made.name == name).unwrap();
        Scene {
            game: made.game_id,
            team,
            conversation: made.conversation_id,
            passage: made.start.expect("its first Passage"),
        }
    }

    fn edit(&self, person: Person, scene: &Scene, edits: Vec<Edit>) -> Outcome {
        self.act(person, |ctx| edit_conversation(ctx, scene.conversation, edits))
    }

    fn node(&self, scene: &Scene, node_id: u64) -> Node {
        let nodes = conversation_nodes(&self.view(OLA), scene.conversation);
        nodes.into_iter().find(|node| node.node_id == node_id).unwrap()
    }

    fn option(&self, scene: &Scene) -> ResponseOption {
        let options = conversation_response_options(&self.view(OLA), scene.conversation);
        options.into_iter().find(|option| option.response_option_id == OPTION).unwrap()
    }

    /// Ola invites them, and they accept.
    fn join(&self, person: Person, team: u64, access: Access) -> u64 {
        self.act(OLA, |ctx| create_team_invite(ctx, team, access, None)).unwrap();
        let invite = self
            .invites(OLA)
            .into_iter()
            .find(|invite| invite.team_id == team && invite.status == TeamInviteStatus::Pending)
            .unwrap();
        self.act(person, |ctx| accept_team_invite(ctx, invite.token)).unwrap();
        self.user_id(person, team)
    }

    fn release(&self, person: Person, team: u64) -> Outcome {
        self.act(person, |ctx| make_team_release(ctx, team, None, None))
    }

    fn releases(&self, person: Person) -> Vec<MyTeamRelease> {
        let mut releases = list_team_releases(&self.view(person));
        releases.sort_by_key(|release| (release.team_id, release.number));
        releases
    }

    /// The Conversations of a release, as it has them.
    fn released(&self, person: Person, release: &MyTeamRelease) -> Vec<ConversationContent> {
        let copies = release.conversations.iter().map(|each| each.conversation_copy_id);
        copies.filter_map(|id| released_conversation(&self.view(person), id)).collect()
    }

    fn preview(&self, person: Person, team: u64) -> Result<Vec<Unreleased>, String> {
        preview_team_release(&mut self.0.procedure_context(self.auth(person)), team)
    }

    fn allow_release(&self, by: Person, team: u64, member: u64, can_release: bool) -> Outcome {
        self.act(by, |ctx| set_team_member_can_release(ctx, team, member, can_release))
    }

    fn voices(&self, person: Person, scene: &Scene) -> Vec<ConversationVoice> {
        conversation_voices(&self.view(person), scene.conversation)
    }

    fn variables(&self, person: Person, scene: &Scene) -> Vec<StateVariable> {
        conversation_state_variables(&self.view(person), scene.conversation)
    }

    fn try_voice(&self, person: Person, scene: &Scene, name: &str) -> Outcome {
        self.act(person, |ctx| create_voice(ctx, scene.game, name.into(), None, None, "#5CB0D6".into(), None))
    }

    fn add_voice(&self, scene: &Scene, name: &str) -> u64 {
        self.try_voice(OLA, scene, name).unwrap();
        self.voices(OLA, scene).into_iter().map(|voice| voice.voice_id).max().unwrap()
    }

    /// A number that starts at 0.
    fn try_variable(&self, person: Person, scene: &Scene, owner: StateVariableOwner, name: &str) -> Outcome {
        self.act(person, |ctx| {
            let (value_type, zero) = (StateVariableType::Number, StateValue::Number(0.0));
            create_state_variable(ctx, scene.game, owner, name.into(), value_type, vec![], zero, false, None)
        })
    }

    fn add_variable(&self, scene: &Scene, owner: StateVariableOwner, name: &str) -> u64 {
        self.try_variable(OLA, scene, owner, name).unwrap();
        self.variables(OLA, scene).into_iter().map(|variable| variable.state_variable_id).max().unwrap()
    }

    fn share(&self, scene: &Scene, team: u64, access: Access) {
        self.act(OLA, |ctx| share_conversation(ctx, scene.conversation, team, access)).unwrap();
    }

    /// Nothing of the Conversation can be seen or changed.
    fn assert_shut_out(&self, person: Person, scene: &Scene) {
        let view = self.view(person);
        assert!(open_conversation(&view, scene.conversation).is_none());
        assert!(list_my_conversations(&view).iter().all(|listed| listed.conversation_id != scene.conversation));
        assert!(conversation_content(&view, scene.conversation).is_none());
        assert!(conversation_nodes(&view, scene.conversation).is_empty());
        assert!(conversation_response_options(&view, scene.conversation).is_empty());
        assert!(node_text(&view, scene.passage).is_empty());
        assert!(conversation_editors(&view, scene.conversation).is_empty());
        assert!(conversation_presence(&view, scene.conversation).is_empty());
        assert!(conversation_voices(&view, scene.conversation).is_empty());
        assert!(conversation_state_variables(&view, scene.conversation).is_empty());
        self.assert_writes_refused(person, scene, NO_ACCESS);
    }

    fn assert_writes_refused(&self, person: Person, scene: &Scene, message: &str) {
        for outcome in [
            self.edit(person, scene, vec![]),
            self.edit(person, scene, vec![node(scene.passage, NodeChange::Name("Mine".into()))]),
            self.act(person, |ctx| publish_presence(ctx, scene.conversation, in_text(scene, 0, 0))),
        ] {
            assert_eq!(outcome, Err(message.to_string()));
        }
    }
}

/// The ids of Options in the first Conversation, and of the one in it.
const OPTIONS: u64 = 500;
const OPTION: u64 = 501;
/// For others that a test adds.
const CHECK: u64 = 601;
const SECOND: u64 = 602;

fn node(node_id: u64, change: NodeChange) -> Edit {
    Edit::Node(NodeEdit { node_id, change })
}

fn new(node_id: u64, content: NodeContent) -> Edit {
    node(node_id, NodeChange::Create(NewNode { position: Position { x: 0.0, y: 0.0 }, within: None, content }))
}

fn empty_passage() -> NodeContent {
    NodeContent::Passage(PassageNode { voice_id: None, next: None })
}

fn empty_check() -> NodeContent {
    let code = "check".to_string();
    NodeContent::Check(CheckNode { code, voice_id: None, difficulty: 10.0, once_only: false, success: None, failure: None })
}

fn link(node_id: u64, outlet: Outlet, target: Option<u64>) -> Edit {
    node(node_id, NodeChange::Link(NodeLink { outlet, target }))
}

fn option(change: ResponseOptionChange) -> Edit {
    option_of(OPTION, change)
}

fn option_of(response_option_id: u64, change: ResponseOptionChange) -> Edit {
    Edit::ResponseOption(ResponseOptionEdit { response_option_id, change })
}

fn text(scene: &Scene, update: u8) -> Vec<Edit> {
    vec![node(scene.passage, NodeChange::Text(vec![update]))]
}

fn at(subject: PresenceSubject, field: &str) -> Option<Place> {
    Some(Place { subject, field: field.into(), anchor: 0, head: 0 })
}

fn in_text(scene: &Scene, anchor: u32, head: u32) -> Option<Place> {
    Some(Place { subject: PresenceSubject::Node(scene.passage), field: "text".into(), anchor, head })
}

const NO_CHANGE: VoiceChange = VoiceChange { name: None, identifier: None, title: None, color: None, portrait: PortraitChange::Keep };
const SAME: StateVariableChange =
    StateVariableChange { name: None, enum_values: None, default_value: None, auto_reset: None, description: None };

struct Scene {
    game: u64,
    team: u64,
    conversation: u64,
    passage: u64,
}

// ---- Getting in ----

#[test]
fn a_new_game_comes_with_a_team_its_owner_can_write_in() {
    let (world, scene) = World::new();
    let teams = world.teams(OLA);
    assert_eq!(teams.len(), 1);
    assert_eq!((teams[0].game_id, teams[0].role), (scene.game, Some(Owner)));
    assert_eq!(world.access(OLA, scene.conversation), Some(Write));
}

#[test]
fn a_stranger_is_shut_out() {
    let (world, scene) = World::new();
    world.edit(OLA, &scene, text(&scene, 1)).unwrap();
    world.act(OLA, |ctx| publish_presence(ctx, scene.conversation, in_text(&scene, 0, 0))).unwrap();
    world.assert_shut_out(STRANGER, &scene);
    assert!(world.games(STRANGER).is_empty());
    assert!(world.teams(STRANGER).is_empty());
    assert!(list_my_team_members(&world.view(STRANGER)).is_empty());
}

#[test]
fn someone_signed_out_is_shut_out() {
    let (world, scene) = World::new();
    let nobody = Person("never_connected", 9);
    let view = world.view(nobody);
    assert!(open_conversation(&view, scene.conversation).is_none());
    assert!(conversation_nodes(&view, scene.conversation).is_empty());
    assert!(list_my_conversations(&view).is_empty());
    assert!(world.edit(nobody, &scene, text(&scene, 1)).is_err());
    assert!(world.act(nobody, |ctx| create_game(ctx, "Mine".into())).is_err());
}

#[test]
fn missing_and_forbidden_look_the_same() {
    let (world, scene) = World::new();
    let forbidden = world.edit(STRANGER, &scene, vec![]);
    let missing = world.act(STRANGER, |ctx| edit_conversation(ctx, 999, vec![]));
    assert_eq!(forbidden, missing);
    let forbidden = world.act(STRANGER, |ctx| unshare_conversation(ctx, scene.conversation, scene.team));
    let missing = world.act(STRANGER, |ctx| unshare_conversation(ctx, 999, scene.team));
    assert_eq!(forbidden, missing);
}

#[test]
fn joining_a_team_opens_all_its_conversations() {
    let (world, scene) = World::new();
    let second = world.add_conversation(OLA, scene.team, "Relay Room");
    world.join(ANA, scene.team, Write);
    assert_eq!(world.access(ANA, scene.conversation), Some(Write));
    assert_eq!(world.access(ANA, second.conversation), Some(Write));
    let later = world.add_conversation(OLA, scene.team, "Epilogue");
    assert_eq!(world.access(ANA, later.conversation), Some(Write));
}

#[test]
fn readers_see_everything_live_but_change_nothing() {
    let (world, scene) = World::new();
    world.join(ANA, scene.team, Read);
    world.edit(OLA, &scene, text(&scene, 7)).unwrap();
    world.act(OLA, |ctx| publish_presence(ctx, scene.conversation, in_text(&scene, 2, 4))).unwrap();

    let view = world.view(ANA);
    assert_eq!(world.access(ANA, scene.conversation), Some(Read));
    assert_eq!(conversation_nodes(&view, scene.conversation).len(), 2);
    assert_eq!(conversation_response_options(&view, scene.conversation).len(), 1);
    assert_eq!(node_text(&view, scene.passage)[0].update, vec![7]);
    assert_eq!(conversation_presence(&view, scene.conversation).len(), 1);

    world.assert_writes_refused(ANA, &scene, READ_ONLY);
    assert!(world.act(ANA, |ctx| create_conversation(ctx, scene.team, "Mine".into())).is_err());
}

#[test]
fn owning_a_game_gives_no_access_by_itself() {
    let (world, scene) = World::new();
    world.join(ANA, scene.team, Write);
    let me = world.user_id(OLA, scene.team);
    world.act(OLA, |ctx| remove_team_member(ctx, scene.team, me)).unwrap();
    world.assert_shut_out(OLA, &scene);

    // They still own the Game, so can manage the Team and put themselves back.
    assert!(world.teams(OLA)[0].can_manage);
    assert_eq!(world.members(OLA, scene.team).len(), 1);
    world.act(OLA, |ctx| join_team(ctx, scene.team)).unwrap();
    assert_eq!(world.access(OLA, scene.conversation), Some(Write));
}

#[test]
fn only_a_games_owner_can_join_its_teams_uninvited_or_add_more() {
    let (world, scene) = World::new();
    let other = world.add_team(scene.game, "Audio");
    world.join(ANA, scene.team, Write);
    assert!(world.act(ANA, |ctx| join_team(ctx, other)).is_err());
    assert!(world.act(ANA, |ctx| create_team(ctx, scene.game, "Mine".into())).is_err());
}

// ---- Sharing ----

#[test]
fn sharing_gives_the_lower_of_both_levels() {
    for (role, shared_at, expected) in
        [(Write, Write, Write), (Write, Read, Read), (Read, Write, Read), (Read, Read, Read)]
    {
        let (world, scene) = World::new();
        let audio = world.add_team(scene.game, "Audio");
        world.join(ANA, audio, role);
        world.assert_shut_out(ANA, &scene);
        world.share(&scene, audio, shared_at);
        assert_eq!(world.access(ANA, scene.conversation), Some(expected), "{role:?} on Team, shared {shared_at:?}");
        assert_eq!(list_my_conversations(&world.view(ANA)).len(), 1);
    }
}

#[test]
fn several_teams_give_the_highest_level_once() {
    let (world, scene) = World::new();
    let (audio, voices) = (world.add_team(scene.game, "Audio"), world.add_team(scene.game, "Voices"));
    for team in [audio, voices] {
        world.join(ANA, team, Write);
    }
    world.share(&scene, audio, Read);
    world.share(&scene, voices, Write);
    assert_eq!(world.access(ANA, scene.conversation), Some(Write));
    assert_eq!(list_my_conversations(&world.view(ANA)).len(), 1);

    // Being shared with can't lower what the owning Team gives.
    world.join(BEN, scene.team, Write);
    world.join(BEN, audio, Read);
    assert_eq!(world.access(BEN, scene.conversation), Some(Write));
}

#[test]
fn sharing_again_changes_the_level_and_unsharing_ends_it() {
    let (world, scene) = World::new();
    let audio = world.add_team(scene.game, "Audio");
    world.join(ANA, audio, Write);
    world.share(&scene, audio, Write);
    world.share(&scene, audio, Read);
    assert_eq!(world.access(ANA, scene.conversation), Some(Read));
    let shared_with = world.open(OLA, scene.conversation).unwrap().shared_with;
    assert_eq!(shared_with, vec![SharedTeam { team_id: audio, access: Read }]);

    world.act(OLA, |ctx| unshare_conversation(ctx, scene.conversation, audio)).unwrap();
    world.assert_shut_out(ANA, &scene);
}

#[test]
fn only_writers_on_the_owning_team_can_share() {
    let (world, scene) = World::new();
    let (audio, voices) = (world.add_team(scene.game, "Audio"), world.add_team(scene.game, "Voices"));
    world.join(ANA, audio, Write);
    world.share(&scene, audio, Write);
    world.join(BEN, scene.team, Read);
    for person in [ANA, BEN, STRANGER] {
        assert!(world.act(person, |ctx| share_conversation(ctx, scene.conversation, voices, Read)).is_err());
        assert!(world.act(person, |ctx| unshare_conversation(ctx, scene.conversation, audio)).is_err());
    }
    assert!(!world.open(ANA, scene.conversation).unwrap().can_share);
    assert!(!world.open(BEN, scene.conversation).unwrap().can_share);

    let ben = world.user_id(BEN, scene.team);
    world.act(OLA, |ctx| set_team_member_role(ctx, scene.team, ben, Writer)).unwrap();
    assert!(world.open(BEN, scene.conversation).unwrap().can_share);
    world.act(BEN, |ctx| share_conversation(ctx, scene.conversation, voices, Read)).unwrap();
}

#[test]
fn conversations_stay_within_their_game() {
    let (world, scene) = World::new();
    world.act(OLA, |ctx| create_game(ctx, "Another".into())).unwrap();
    let elsewhere = world.teams(OLA).into_iter().find(|team| team.game_id != scene.game).unwrap().team_id;
    assert!(world.act(OLA, |ctx| share_conversation(ctx, scene.conversation, elsewhere, Read)).is_err());
    assert!(world.act(OLA, |ctx| share_conversation(ctx, scene.conversation, scene.team, Read)).is_err());
}

// ---- Managing Teams ----

#[test]
fn access_ends_as_soon_as_someone_leaves_or_is_removed() {
    let (world, scene) = World::new();
    let ana = world.join(ANA, scene.team, Write);
    let ben = world.join(BEN, scene.team, Write);
    assert!(world.act(ANA, |ctx| remove_team_member(ctx, scene.team, ben)).is_err());

    world.act(ANA, |ctx| remove_team_member(ctx, scene.team, ana)).unwrap();
    world.assert_shut_out(ANA, &scene);
    world.act(OLA, |ctx| remove_team_member(ctx, scene.team, ben)).unwrap();
    world.assert_shut_out(BEN, &scene);
    assert_eq!(world.members(OLA, scene.team).len(), 1);
}

#[test]
fn a_team_can_have_several_owners_who_all_manage_it() {
    let (world, scene) = World::new();
    let ana = world.join(ANA, scene.team, Read);
    let ben = world.join(BEN, scene.team, Read);
    assert!(world.act(ANA, |ctx| set_team_member_role(ctx, scene.team, ana, Owner)).is_err());

    world.act(OLA, |ctx| set_team_member_role(ctx, scene.team, ana, Owner)).unwrap();
    assert_eq!(world.access(ANA, scene.conversation), Some(Write));
    world.act(ANA, |ctx| set_team_member_role(ctx, scene.team, ben, Writer)).unwrap();
    assert_eq!(world.access(BEN, scene.conversation), Some(Write));
    world.act(ANA, |ctx| create_team_invite(ctx, scene.team, Read, None)).unwrap();
}

#[test]
fn a_team_owner_manages_only_their_own_team() {
    let (world, scene) = World::new();
    let audio = world.add_team(scene.game, "Audio");
    let ana = world.join(ANA, audio, Write);
    let ben = world.join(BEN, scene.team, Read);
    world.act(OLA, |ctx| set_team_member_role(ctx, audio, ana, Owner)).unwrap();
    assert!(world.act(ANA, |ctx| set_team_member_role(ctx, scene.team, ben, Writer)).is_err());
    assert!(world.act(ANA, |ctx| remove_team_member(ctx, scene.team, ben)).is_err());
    assert!(world.act(ANA, |ctx| create_team_invite(ctx, scene.team, Write, None)).is_err());
}

#[test]
fn team_names_are_seen_across_the_game_but_not_members_or_invites() {
    let (world, scene) = World::new();
    let audio = world.add_team(scene.game, "Audio");
    world.join(ANA, audio, Write);
    world.act(OLA, |ctx| create_team_invite(ctx, audio, Write, None)).unwrap();

    let names: Vec<_> = world.teams(ANA).into_iter().map(|team| (team.name, team.role)).collect();
    assert_eq!(names, vec![("Main Team".to_string(), None), ("Audio".to_string(), Some(Writer))]);
    assert_eq!(world.members(ANA, audio).len(), 2);
    assert!(world.members(ANA, scene.team).is_empty());
    assert!(world.invites(ANA).is_empty());
    assert_eq!(world.invites(OLA).len(), 2);
}

#[test]
fn an_invite_works_once() {
    let (world, scene) = World::new();
    world.act(OLA, |ctx| create_team_invite(ctx, scene.team, Read, Some("  ".into()))).unwrap();
    let invite = world.invites(OLA).pop().unwrap();
    assert_eq!(invite.recipient_label, None);

    // Opening your own link doesn't use it up.
    assert!(world.act(OLA, |ctx| accept_team_invite(ctx, invite.token.clone())).is_err());
    world.act(ANA, |ctx| accept_team_invite(ctx, invite.token.clone())).unwrap();
    assert_eq!(world.members(ANA, scene.team).iter().find(|member| member.is_me).unwrap().role, Reader);
    assert!(world.act(BEN, |ctx| accept_team_invite(ctx, invite.token)).is_err());
    world.assert_shut_out(BEN, &scene);
}

#[test]
fn a_revoked_invite_lets_nobody_in() {
    let (world, scene) = World::new();
    world.act(OLA, |ctx| create_team_invite(ctx, scene.team, Write, None)).unwrap();
    let invite = world.invites(OLA).pop().unwrap();
    assert!(world.act(ANA, |ctx| revoke_team_invite(ctx, invite.invite_id)).is_err());
    world.act(OLA, |ctx| revoke_team_invite(ctx, invite.invite_id)).unwrap();
    assert!(world.act(ANA, |ctx| accept_team_invite(ctx, invite.token)).is_err());
    world.assert_shut_out(ANA, &scene);
}

// ---- Editing ----

#[test]
fn every_kind_of_edit_is_kept() {
    let (world, scene) = World::new();
    let voice = world.add_voice(&scene, "Captain");
    let trust = Some(world.add_variable(&scene, StateVariableOwner::Voice(voice), "trust"));
    let condition = Condition {
        parts: vec![
            ConditionPart {
                within: None,
                rule: ConditionRule::Group(ConditionGroup { logic: ConditionLogic::And, negated: true }),
            },
            compare(Some(0), trust),
            went(Some(0), CHECK),
        ],
    };
    let mutations = vec![
        StateMutation { id: "m".into(), state_variable_id: trust, change: StateChange::Increment(1.0) },
        StateMutation { id: "n".into(), state_variable_id: None, change: StateChange::Lock(CHECK) },
        StateMutation { id: "o".into(), state_variable_id: None, change: StateChange::Unlock(CHECK) },
    ];
    let fields = vec![SignalField { name: "loud".into(), value: StateValue::Boolean(true) }];
    let signals = vec![Signal { id: "s".into(), name: "horn".into(), fields }];
    let case = |id, condition, next| BranchCase { id, condition, next };
    let turn = |id, next| SequenceTurn { id, next };
    let (branch, sequence, effect, stack, portal, exit) = (701, 702, 703, 704, 705, 706);
    let first = Some(scene.passage);
    // The first ones lead to what only comes later.
    let edits = vec![
        Edit::Rename("Pier ".into()),
        Edit::SetStart(Some(SECOND)),
        Edit::SetStartPosition(Position { x: -3.0, y: 4.5 }),
        new(branch, NodeContent::Branch(BranchNode { cases: vec![case(1, None, Some(SECOND))], otherwise: None })),
        node(branch, NodeChange::Cases(vec![case(2, Some(condition.clone()), None), case(1, None, None)])),
        link(branch, Outlet::Way(2), Some(CHECK)),
        link(branch, Outlet::Otherwise, Some(sequence)),
        new(sequence, NodeContent::Sequence(SequenceNode { turns: vec![], after_last: AfterLast::Stay })),
        node(sequence, NodeChange::Turns(vec![turn(1, Some(effect)), turn(2, None)])),
        node(sequence, NodeChange::AfterLast(AfterLast::Loop)),
        link(sequence, Outlet::Way(2), first),
        new(effect, NodeContent::Effect(EffectNode { mutations: vec![], signals: vec![], next: None })),
        node(effect, NodeChange::Mutations(mutations.clone())),
        node(effect, NodeChange::Signals(signals.clone())),
        node(effect, NodeChange::Within(Some(StackPlace { stack_id: stack, place: 2.0 }))),
        new(stack, NodeContent::Stack(StackNode { next: None })),
        link(stack, Outlet::Next, Some(portal)),
        new(portal, NodeContent::Portal(PortalNode { exit_id: 707 })),
        new(707, NodeContent::Exit(ExitNode { color: 4, next: None })),
        node(portal, NodeChange::Exit(exit)),
        new(exit, NodeContent::Exit(ExitNode { color: 3, next: None })),
        link(exit, Outlet::Next, Some(OPTIONS)),
        new(SECOND, empty_passage()),
        node(SECOND, NodeChange::Name("At the pier".into())),
        node(SECOND, NodeChange::Voice(Some(voice))),
        node(SECOND, NodeChange::Position(Position { x: 1.5, y: -2.0 })),
        node(SECOND, NodeChange::Text(vec![8])),
        link(SECOND, Outlet::Next, first),
        new(CHECK, empty_check()),
        node(CHECK, NodeChange::Code("sway_the_captain".into())),
        node(CHECK, NodeChange::Voice(Some(voice))),
        node(CHECK, NodeChange::Difficulty(12.5)),
        node(CHECK, NodeChange::OnceOnly(true)),
        node(CHECK, NodeChange::Secret(true)),
        link(CHECK, Outlet::Success, Some(SECOND)),
        link(CHECK, Outlet::Failure, first),
        option(ResponseOptionChange::Place(2.5)),
        option(ResponseOptionChange::Next(Some(SECOND))),
        option(ResponseOptionChange::ToneTag(Some("Calm".into()))),
        option(ResponseOptionChange::Condition(Some(condition.clone()))),
        option(ResponseOptionChange::HideWhenUnmet(true)),
        option(ResponseOptionChange::Text(vec![9])),
    ];
    // Twice, as when the connection broke before the editor heard that they'd arrived.
    for _ in 0..2 {
        world.edit(OLA, &scene, edits.clone()).unwrap();
        let conversation = world.open(OLA, scene.conversation).unwrap();
        assert_eq!((conversation.name.as_str(), conversation.start), ("Pier ", Some(SECOND)));
        assert_eq!(conversation.start_position, Position { x: -3.0, y: 4.5 });
        assert_eq!(conversation_nodes(&world.view(OLA), scene.conversation).len(), 11);

        let content = |id| world.node(&scene, id).content;
        assert_eq!(content(branch), NodeContent::Branch(BranchNode {
            // The list says what the new one leads to, but not the one that was there already.
            cases: vec![case(2, Some(condition.clone()), Some(CHECK)), case(1, None, Some(SECOND))],
            otherwise: Some(sequence),
        }));
        let turns = vec![turn(1, Some(effect)), turn(2, first)];
        assert_eq!(content(sequence), NodeContent::Sequence(SequenceNode { turns, after_last: AfterLast::Loop }));
        let (mutations, signals) = (mutations.clone(), signals.clone());
        assert_eq!(content(effect), NodeContent::Effect(EffectNode { mutations, signals, next: None }));
        assert_eq!(world.node(&scene, effect).within, Some(StackPlace { stack_id: stack, place: 2.0 }));
        assert_eq!(content(stack), NodeContent::Stack(StackNode { next: Some(portal) }));
        assert_eq!(content(portal), NodeContent::Portal(PortalNode { exit_id: exit }));
        assert_eq!(content(exit), NodeContent::Exit(ExitNode { color: 3, next: Some(OPTIONS) }));
        assert_eq!(content(CHECK), NodeContent::Check(CheckNode {
            code: "sway_the_captain".into(),
            voice_id: Some(voice),
            difficulty: 12.5,
            once_only: true,
            success: Some(SECOND),
            failure: first,
        }));
        assert!(world.node(&scene, CHECK).secret);
        let second = world.node(&scene, SECOND);
        assert_eq!((second.name.as_str(), second.position), ("At the pier", Position { x: 1.5, y: -2.0 }));
        assert_eq!(second.content, NodeContent::Passage(PassageNode { voice_id: Some(voice), next: first }));
        let text = node_text(&world.view(OLA), SECOND).remove(0);
        assert_eq!((text.response_option_id, text.update), (None, vec![8]));

        let option = world.option(&scene);
        assert_eq!((option.node_id, option.place, option.next), (OPTIONS, 2.5, Some(SECOND)));
        assert_eq!((option.tone_tag.as_deref(), option.condition), (Some("Calm"), Some(condition.clone())));
        assert!(option.hide_when_unmet);
        let text = node_text(&world.view(OLA), OPTIONS).remove(0);
        assert_eq!((text.response_option_id, text.update), (Some(OPTION), vec![9]));
    }
}

fn compare(within: Option<u32>, state_variable_id: Option<u64>) -> ConditionPart {
    let (operator, value) = (CompareOperator::Eq, StateValue::Number(1.0));
    ConditionPart { within, rule: ConditionRule::Comparison(ConditionComparison { state_variable_id, operator, value }) }
}

fn went(within: Option<u32>, check_id: u64) -> ConditionPart {
    let result = CheckResult::Failed;
    ConditionPart { within, rule: ConditionRule::Check(ConditionCheck { check_id, result }) }
}

/// A Branch with one case, which has this Condition.
fn when(parts: Vec<ConditionPart>) -> NodeContent {
    let cases = vec![BranchCase { id: 1, condition: Some(Condition { parts }), next: None }];
    NodeContent::Branch(BranchNode { cases, otherwise: None })
}

fn changes(state_variable_id: Option<u64>, change: StateChange) -> NodeContent {
    let mutations = vec![StateMutation { id: "m".into(), state_variable_id, change }];
    NodeContent::Effect(EffectNode { mutations, signals: vec![], next: None })
}

#[test]
fn edits_are_saved_together_or_not_at_all() {
    let (world, scene) = World::new();
    let name = node(scene.passage, NodeChange::Name("New".into()));
    assert!(world.edit(OLA, &scene, vec![name, Edit::SetStart(Some(999))]).is_err());
    assert_eq!(world.node(&scene, scene.passage).name, "");
}

#[test]
fn edits_only_reach_the_conversation_they_are_for() {
    let (world, scene) = World::new();
    let other = world.add_conversation(OLA, scene.team, "Relay Room");
    let theirs = world.add_variable(&other, StateVariableOwner::Conversation(other.conversation), "mood");
    world.act(OLA, |ctx| create_game(ctx, "Another".into())).unwrap();
    let elsewhere = world.teams(OLA).into_iter().find(|team| team.game_id != scene.game).unwrap();
    let foreign = Scene { game: elsewhere.game_id, ..world.add_conversation(OLA, elsewhere.team_id, "Far away") };
    let voice = world.add_voice(&foreign, "Someone else");
    let variable = world.add_variable(&foreign, StateVariableOwner::Game, "weather");

    world.edit(OLA, &scene, vec![new(CHECK, empty_check())]).unwrap();
    for edit in [
        node(other.passage, NodeChange::Name("Mine".into())),
        node(other.passage, NodeChange::Delete),
        node(other.passage, NodeChange::Text(vec![1])),
        new(other.passage, empty_passage()),
        Edit::SetStart(Some(other.passage)),
        link(scene.passage, Outlet::Next, Some(other.passage)),
        link(CHECK, Outlet::Failure, Some(other.passage)),
        option(ResponseOptionChange::Next(Some(other.passage))),
        option(ResponseOptionChange::Condition(Some(Condition { parts: vec![compare(None, Some(variable))] }))),
        node(scene.passage, NodeChange::Voice(Some(voice))),
        node(CHECK, NodeChange::Voice(Some(voice))),
        new(701, NodeContent::Passage(PassageNode { voice_id: Some(voice), next: None })),
        new(701, NodeContent::Passage(PassageNode { voice_id: None, next: Some(other.passage) })),
        new(701, changes(Some(theirs), StateChange::Toggle)),
        new(701, changes(Some(variable), StateChange::Toggle)),
        new(701, when(vec![compare(None, Some(theirs))])),
    ] {
        assert!(world.edit(OLA, &scene, vec![edit.clone()]).is_err(), "accepted {edit:?}");
    }
    // Nor can what's in this one be reached from another.
    for edit in [
        option(ResponseOptionChange::Delete),
        option(ResponseOptionChange::Create(other.passage)),
        option_of(777, ResponseOptionChange::Create(OPTIONS)),
        new(701, changes(None, StateChange::Lock(CHECK))),
        new(701, when(vec![went(None, CHECK)])),
    ] {
        assert!(world.edit(OLA, &other, vec![edit.clone()]).is_err(), "accepted {edit:?}");
    }
}

#[test]
fn only_what_a_node_is_for_can_be_referred_to() {
    let (world, scene) = World::new();
    let (stack, exit) = (701, 702);
    let within = |stack_id| NodeChange::Within(Some(StackPlace { stack_id, place: 0.0 }));
    let uses = |stack, exit, check| {
        [
            node(scene.passage, within(stack)),
            new(703, NodeContent::Portal(PortalNode { exit_id: exit })),
            new(704, changes(None, StateChange::Unlock(check))),
            new(705, when(vec![went(None, check)])),
            option(ResponseOptionChange::Condition(Some(Condition { parts: vec![went(None, check)] }))),
        ]
    };
    for edit in uses(stack, exit, CHECK) {
        assert!(world.edit(OLA, &scene, vec![edit]).is_err(), "it doesn't exist yet");
    }
    let made = vec![
        new(stack, NodeContent::Stack(StackNode { next: None })),
        new(exit, NodeContent::Exit(ExitNode { color: 0, next: None })),
        new(CHECK, empty_check()),
    ];
    world.edit(OLA, &scene, made).unwrap();
    for edit in uses(CHECK, stack, exit) {
        assert!(world.edit(OLA, &scene, vec![edit]).is_err(), "it's something else");
    }
    // Only its portals lead to an exit.
    assert!(world.edit(OLA, &scene, vec![Edit::SetStart(Some(exit))]).is_err());
    assert!(world.edit(OLA, &scene, vec![node(CHECK, within(stack))]).is_err(), "it leads two ways");
    // Also when they were deleted, as they can be restored.
    for id in [stack, exit, CHECK] {
        world.edit(OLA, &scene, vec![node(id, NodeChange::Delete)]).unwrap();
    }
    world.edit(OLA, &scene, uses(stack, exit, CHECK).to_vec()).unwrap();
}

#[test]
fn a_node_only_has_what_its_kind_has() {
    let (world, scene) = World::new();
    world.edit(OLA, &scene, vec![new(CHECK, empty_check())]).unwrap();
    for edit in [
        link(scene.passage, Outlet::Success, None),
        link(CHECK, Outlet::Next, None),
        link(OPTIONS, Outlet::Next, None),
        node(OPTIONS, NodeChange::Voice(None)),
        node(CHECK, NodeChange::Text(vec![1])),
        node(scene.passage, NodeChange::Code("sway".into())),
        node(scene.passage, NodeChange::Difficulty(1.0)),
        node(scene.passage, NodeChange::OnceOnly(true)),
        node(scene.passage, NodeChange::Secret(true)),
        node(CHECK, NodeChange::Cases(vec![])),
        node(CHECK, NodeChange::Turns(vec![])),
        node(CHECK, NodeChange::AfterLast(AfterLast::Loop)),
        node(CHECK, NodeChange::Mutations(vec![])),
        node(CHECK, NodeChange::Signals(vec![])),
        option_of(777, ResponseOptionChange::Create(scene.passage)),
    ] {
        assert!(world.edit(OLA, &scene, vec![edit.clone()]).is_err(), "accepted {edit:?}");
    }
}

#[test]
fn what_makes_no_sense_or_is_too_much_is_refused() {
    let (world, scene) = World::new();
    let long = "é".repeat(201);
    let (branch, sequence) = (701, 702);
    let ways = vec![
        new(CHECK, empty_check()),
        new(branch, NodeContent::Branch(BranchNode { cases: vec![], otherwise: None })),
        new(sequence, NodeContent::Sequence(SequenceNode { turns: vec![], after_last: AfterLast::Stay })),
    ];
    world.edit(OLA, &scene, ways).unwrap();
    let cases = |ids: std::ops::Range<u64>| ids.map(|id| BranchCase { id, condition: None, next: None }).collect::<Vec<_>>();
    let turns = |ids: std::ops::Range<u64>| ids.map(|id| SequenceTurn { id, next: None }).collect::<Vec<_>>();
    let condition = |parts| option(ResponseOptionChange::Condition(Some(Condition { parts })));
    for edit in [
        Edit::SetStartPosition(Position { x: 0.0, y: f64::INFINITY }),
        Edit::Rename("  ".into()),
        Edit::Rename(long.clone()),
        node(scene.passage, NodeChange::Name(long.clone())),
        node(scene.passage, NodeChange::Position(Position { x: f64::NAN, y: 0.0 })),
        node(scene.passage, NodeChange::Text(vec![0; 100_001])),
        node(scene.passage, NodeChange::Text(vec![])),
        option(ResponseOptionChange::Text(vec![])),
        option(ResponseOptionChange::ToneTag(Some(long))),
        option(ResponseOptionChange::Place(f64::INFINITY)),
        condition(vec![]),
        condition(vec![compare(None, None), compare(None, None)]),
        condition(vec![compare(None, None), compare(Some(0), None)]),
        condition(vec![compare(Some(0), None)]),
        condition(vec![compare(None, None); 101]),
        new(703, when(vec![])),
        node(branch, NodeChange::Cases(cases(0..51))),
        node(branch, NodeChange::Cases([cases(0..2), cases(1..2)].concat())),
        node(sequence, NodeChange::Turns(turns(0..51))),
        node(sequence, NodeChange::Turns([turns(0..2), turns(1..2)].concat())),
        node(CHECK, NodeChange::Code("".into())),
        node(CHECK, NodeChange::Code("sway him".into())),
        node(CHECK, NodeChange::Code("a".repeat(65))),
        node(CHECK, NodeChange::Difficulty(f64::NAN)),
    ] {
        assert!(world.edit(OLA, &scene, vec![edit.clone()]).is_err(), "accepted {edit:?}");
    }
    world.edit(OLA, &scene, vec![node(scene.passage, NodeChange::Name("é".repeat(200)))]).unwrap();
    world.edit(OLA, &scene, vec![node(branch, NodeChange::Cases(cases(0..50)))]).unwrap();

    let create = |id| option_of(id, ResponseOptionChange::Create(OPTIONS));
    world.edit(OLA, &scene, (1000..1049).map(create).collect()).unwrap();
    assert!(world.edit(OLA, &scene, vec![create(2000)]).is_err());
    // A deleted one leaves room, and then can't come back.
    world.edit(OLA, &scene, vec![option(ResponseOptionChange::Delete), create(2000)]).unwrap();
    assert!(world.edit(OLA, &scene, vec![option(ResponseOptionChange::Restore)]).is_err());
}

#[test]
fn a_deleted_node_keeps_everything_for_when_it_is_restored() {
    let (world, scene) = World::new();
    let ana = world.join(ANA, scene.team, Write);
    world.edit(OLA, &scene, vec![new(SECOND, empty_passage()), option(ResponseOptionChange::Next(Some(SECOND)))]).unwrap();

    world.0.clock.advance(Duration::from_secs(5).into());
    world.edit(ANA, &scene, vec![node(SECOND, NodeChange::Delete)]).unwrap();
    let deleted = world.node(&scene, SECOND).deleted.expect("deleted");
    assert_eq!((deleted.by, deleted.at), (ana, world.0.clock.now()));
    assert_eq!(world.option(&scene).next, Some(SECOND));

    // Typed by someone who hadn't yet seen it go. Deleting it again changes nothing.
    world.edit(OLA, &scene, vec![node(SECOND, NodeChange::Text(vec![2]))]).unwrap();
    world.edit(OLA, &scene, vec![node(SECOND, NodeChange::Delete)]).unwrap();
    assert_eq!(world.node(&scene, SECOND).deleted.unwrap().by, ana);

    world.edit(OLA, &scene, vec![node(SECOND, NodeChange::Restore)]).unwrap();
    let restored = world.node(&scene, SECOND);
    assert_eq!((restored.deleted, restored.updated.unwrap().by), (None, world.user_id(OLA, scene.team)));
    assert_eq!(node_text(&world.view(OLA), SECOND)[0].update, vec![2]);
}

/// What game code calls those that aren't deleted.
fn codes(world: &World, scene: &Scene) -> Vec<String> {
    let mut nodes = conversation_nodes(&world.view(OLA), scene.conversation);
    nodes.sort_by_key(|node| node.node_id);
    nodes.retain(|node| node.deleted.is_none());
    let codes = nodes.into_iter().filter_map(|node| match node.content {
        NodeContent::Check(check) => Some(check.code),
        _ => None,
    });
    codes.collect()
}

#[test]
fn a_checks_code_is_unique_within_its_conversation() {
    let (world, scene) = World::new();
    let named = |id, code: &str| node(id, NodeChange::Code(code.into()));
    world.edit(OLA, &scene, (601..604).map(|id| new(id, empty_check())).collect()).unwrap();
    assert_eq!(codes(&world, &scene), ["check", "check2", "check3"]);

    // Whoever is second gets another, instead of losing what they did. Sending it again keeps it.
    for _ in 0..2 {
        world.edit(OLA, &scene, vec![named(601, "Sway"), named(602, "sway")]).unwrap();
        assert_eq!(codes(&world, &scene), ["Sway", "sway2", "check3"]);
    }

    let other = world.add_conversation(OLA, scene.team, "Relay Room");
    world.edit(OLA, &other, vec![new(604, empty_check()), named(604, "Sway")]).unwrap();
    assert_eq!(codes(&world, &other), ["Sway"]);

    // One that's restored makes do with what's free.
    let (delete, restore) = (node(602, NodeChange::Delete), node(602, NodeChange::Restore));
    world.edit(OLA, &scene, vec![delete, named(603, "sway2"), restore]).unwrap();
    assert_eq!(codes(&world, &scene), ["Sway", "sway2_2", "sway2"]);
}

#[test]
fn a_copy_only_has_what_players_can_get_to() {
    let (world, scene) = World::new();
    let (stack, item, gone, lost) = (701, 702, 703, 704);
    let within = |stack_id, place| NodeChange::Within(Some(StackPlace { stack_id, place }));
    let content = || {
        let content = conversation_content(&world.view(OLA), scene.conversation).unwrap();
        let next = |node: &NodeCopy| match &node.content {
            NodeContent::Passage(passage) => passage.next,
            NodeContent::Stack(stack) => stack.next,
            _ => None,
        };
        let nodes = content.nodes.iter().map(|node| (node.node_id, next(node))).collect::<Vec<_>>();
        (content.conversation.start, nodes, content.nodes.iter().flat_map(|node| &node.options).map(|each| each.next).collect::<Vec<_>>())
    };
    let edits = vec![
        node(OPTIONS, NodeChange::Delete),
        new(stack, NodeContent::Stack(StackNode { next: Some(scene.passage) })),
        new(item, empty_passage()),
        node(item, within(stack, 1.0)),
        new(gone, NodeContent::Stack(StackNode { next: None })),
        new(lost, empty_passage()),
        node(lost, within(gone, 1.0)),
        link(scene.passage, Outlet::Next, Some(item)),
        Edit::SetStart(Some(lost)),
    ];
    world.edit(OLA, &scene, edits).unwrap();
    let all = vec![(scene.passage, Some(stack)), (stack, Some(scene.passage)), (item, None), (gone, None), (lost, None)];
    let sorted = |(start, mut nodes, options): (Option<u64>, Vec<_>, Vec<Option<u64>>)| {
        nodes.sort();
        (start, nodes, options)
    };
    let expected = |mut nodes: Vec<_>| {
        nodes.sort();
        nodes
    };
    // What leads to something in a Stack leads to the Stack.
    assert_eq!(sorted(content()), (Some(gone), expected(all), vec![]));

    // What's in it goes with a Stack, and nothing leads there anymore.
    world.edit(OLA, &scene, vec![node(gone, NodeChange::Delete), node(OPTIONS, NodeChange::Restore)]).unwrap();
    world.edit(OLA, &scene, vec![option(ResponseOptionChange::Next(Some(lost)))]).unwrap();
    let rest = vec![(scene.passage, Some(stack)), (stack, Some(scene.passage)), (item, None), (OPTIONS, None)];
    assert_eq!(sorted(content()), (None, expected(rest), vec![None]));
}

#[test]
fn only_people_who_changed_something_are_named() {
    let (world, scene) = World::new();
    let names = |world: &World| -> Vec<_> {
        conversation_editors(&world.view(OLA), scene.conversation).into_iter().map(|editor| editor.user_id).collect()
    };
    let (ola, ana) = (world.user_id(OLA, scene.team), world.join(ANA, scene.team, Write));
    world.join(BEN, scene.team, Write);
    assert_eq!(names(&world), vec![ola]);
    world.edit(ANA, &scene, vec![new(CHECK, empty_check())]).unwrap();
    assert_eq!(names(&world), vec![ola, ana]);
    let ben = world.user_id(BEN, scene.team);
    world.edit(BEN, &scene, vec![option(ResponseOptionChange::Place(2.0))]).unwrap();
    assert_eq!(names(&world), vec![ola, ana, ben]);

    // They stay named once they've left.
    world.act(OLA, |ctx| remove_team_member(ctx, scene.team, ana)).unwrap();
    assert_eq!(names(&world), vec![ola, ana, ben]);
}

#[test]
fn a_cursor_carries_the_name_its_owner_signed_in_with() {
    let (world, scene) = World::new();
    let cursors = |world: &World| conversation_presence(&world.view(OLA), scene.conversation);
    world.join(ANA, scene.team, Write);
    world
        .act(ANA, |ctx| set_profile(ctx, Some(" Ana ".into()), Some("javascript:alert(1)".into())))
        .unwrap();
    world.act(ANA, |ctx| publish_presence(ctx, scene.conversation, in_text(&scene, 1, 1))).unwrap();
    world.act(ANA, |ctx| publish_presence(ctx, scene.conversation, in_text(&scene, 3, 5))).unwrap();
    let shown = cursors(&world);
    assert_eq!(shown.len(), 1);
    assert_eq!((shown[0].label.as_str(), shown[0].image_url.as_deref()), ("Ana", None));
    assert_eq!((shown[0].place.anchor, shown[0].place.head), (3, 5));

    world.act(ANA, |ctx| Ok(identity_disconnected(ctx))).unwrap();
    assert!(cursors(&world).is_empty());
}

#[test]
fn a_cursor_disappears_with_its_owners_write() {
    let (world, scene) = World::new();
    let ana = world.join(ANA, scene.team, Write);
    world.act(ANA, |ctx| publish_presence(ctx, scene.conversation, in_text(&scene, 1, 1))).unwrap();
    world.act(OLA, |ctx| set_team_member_role(ctx, scene.team, ana, Reader)).unwrap();
    assert!(conversation_presence(&world.view(OLA), scene.conversation).is_empty());
}

#[test]
fn closing_an_editor_only_hides_its_own_cursor() {
    let (world, scene) = World::new();
    world.join(ANA, scene.team, Write);
    for person in [OLA, ANA] {
        world.act(person, |ctx| publish_presence(ctx, scene.conversation, in_text(&scene, 1, 1))).unwrap();
    }
    world.act(ANA, |ctx| Ok(identity_disconnected(ctx))).unwrap();
    let shown = conversation_presence(&world.view(OLA), scene.conversation);
    assert_eq!(shown.len(), 1);
    assert_eq!(shown[0].connection_id, ConnectionId::from_u128(OLA.1));
}

// ---- Voices ----

#[test]
fn a_new_conversation_starts_without_a_voice() {
    let (world, scene) = World::new();
    assert_eq!(world.node(&scene, scene.passage).content.voice_id(), None);
    assert!(world.voices(OLA, &scene).is_empty());
    assert!(world.variables(OLA, &scene).is_empty());
}

#[test]
fn every_team_in_a_game_writes_with_the_same_voices() {
    let (world, scene) = World::new();
    let audio = world.add_team(scene.game, "Audio");
    world.join(ANA, audio, Write);
    let theirs = world.add_conversation(ANA, audio, "Radio Play");
    let mara = world.add_voice(&scene, " Mara ");
    world.act(ANA, |ctx| update_voice(ctx, mara, VoiceChange { title: Some("Operator".into()), ..NO_CHANGE })).unwrap();

    let seen = world.voices(OLA, &scene);
    assert_eq!((seen[0].name.as_str(), seen[0].title.as_deref(), seen[0].color.as_str()), ("Mara", Some("Operator"), "#5cb0d6"));
    assert_eq!(world.voices(ANA, &theirs)[0].voice_id, mara);
    // It isn't a way into the other Team's Conversations.
    world.assert_shut_out(ANA, &scene);
}

#[test]
fn changing_a_voice_takes_write_on_one_of_its_games_teams() {
    let (world, scene) = World::new();
    let mara = world.add_voice(&scene, "Mara");
    world.join(ANA, scene.team, Read);
    world.act(BEN, |ctx| create_game(ctx, "Elsewhere".into())).unwrap();
    assert_eq!(world.voices(ANA, &scene).len(), 1);

    let missing = world.act(ANA, |ctx| delete_voice(ctx, 999));
    for person in [ANA, BEN, STRANGER] {
        assert!(world.try_voice(person, &scene, "Mine").is_err());
        assert_eq!(world.act(person, |ctx| delete_voice(ctx, mara)).is_err(), true);
        assert!(world.act(person, |ctx| restore_voice(ctx, mara)).is_err());
        assert!(world.act(person, |ctx| update_voice(ctx, mara, NO_CHANGE)).is_err());
    }
    assert_eq!(world.act(ANA, |ctx| delete_voice(ctx, mara)), missing);

    // Read here and Write on another Team is enough, as the Voice is just as much that Team's.
    world.join(ANA, world.add_team(scene.game, "Audio"), Write);
    assert_eq!(world.open(ANA, scene.conversation).map(|open| (open.access, open.game_access)), Some((Read, Write)));
    world.act(ANA, |ctx| delete_voice(ctx, mara)).unwrap();
}

#[test]
fn two_people_changing_different_things_about_a_voice_both_keep_theirs() {
    let (world, scene) = World::new();
    let mara = world.add_voice(&scene, "Mara");
    world.act(OLA, |ctx| update_voice(ctx, mara, VoiceChange { title: Some("Operator".into()), ..NO_CHANGE })).unwrap();
    world.act(OLA, |ctx| update_voice(ctx, mara, VoiceChange { color: Some("#000000".into()), ..NO_CHANGE })).unwrap();
    let seen = world.voices(OLA, &scene).pop().unwrap();
    assert_eq!((seen.name.as_str(), seen.title.as_deref(), seen.color.as_str()), ("Mara", Some("Operator"), "#000000"));
    world.act(OLA, |ctx| update_voice(ctx, mara, VoiceChange { title: Some(" ".into()), ..NO_CHANGE })).unwrap();
    assert_eq!(world.voices(OLA, &scene)[0].title, None);
    for change in [
        VoiceChange { name: Some(" ".into()), ..NO_CHANGE },
        VoiceChange { color: Some("red".into()), ..NO_CHANGE },
        VoiceChange { portrait: PortraitChange::Replace(b"<svg/>".to_vec()), ..NO_CHANGE },
    ] {
        assert!(world.act(OLA, |ctx| update_voice(ctx, mara, change)).is_err());
    }
}

#[test]
fn a_deleted_voice_can_be_restored_with_its_state_variables() {
    let (world, scene) = World::new();
    let mara = world.add_voice(&scene, "Mara");
    world.add_variable(&scene, StateVariableOwner::Voice(mara), "trust");
    world.act(OLA, |ctx| delete_voice(ctx, mara)).unwrap();
    assert!(world.voices(OLA, &scene)[0].deleted);
    assert!(world.try_variable(OLA, &scene, StateVariableOwner::Voice(mara), "mood").is_err());
    world.act(OLA, |ctx| restore_voice(ctx, mara)).unwrap();
    assert!(!world.voices(OLA, &scene)[0].deleted);
    assert_eq!(world.variables(OLA, &scene)[0].deleted, None);
}

// ---- State Variables ----

#[test]
fn a_conversations_own_state_variables_stay_in_it() {
    let (world, scene) = World::new();
    let other = world.add_conversation(OLA, scene.team, "Relay Room");
    let mara = world.add_voice(&scene, "Mara");
    world.add_variable(&scene, StateVariableOwner::Game, "clues");
    world.add_variable(&scene, StateVariableOwner::Voice(mara), "trust");
    world.add_variable(&scene, StateVariableOwner::Conversation(scene.conversation), "heard_humming");
    let names = |scene| world.variables(OLA, scene).into_iter().map(|variable| variable.name).collect::<Vec<_>>();
    assert_eq!(names(&scene), ["clues", "trust", "heard_humming"]);
    assert_eq!(names(&other), ["clues", "trust"]);
}

#[test]
fn a_conversations_own_state_variables_follow_its_access() {
    let (world, scene) = World::new();
    let own = StateVariableOwner::Conversation(scene.conversation);
    let heard = world.add_variable(&scene, own.clone(), "heard");
    let clues = world.add_variable(&scene, StateVariableOwner::Game, "clues");
    let audio = world.add_team(scene.game, "Audio");
    world.join(ANA, audio, Write);

    // Write in the Game, but no Access to the Conversation, and then only Read.
    for _ in 0..2 {
        assert!(world.try_variable(ANA, &scene, own.clone(), "mine").is_err());
        assert!(world.act(ANA, |ctx| delete_state_variable(ctx, heard)).is_err());
        assert!(world.act(ANA, |ctx| update_state_variable(ctx, heard, SAME)).is_err());
        assert!(world.act(ANA, |ctx| restore_state_variable(ctx, heard)).is_err());
        world.share(&scene, audio, Read);
    }
    world.act(ANA, |ctx| delete_state_variable(ctx, clues)).unwrap();
    for person in [BEN, STRANGER] {
        assert!(world.act(person, |ctx| delete_state_variable(ctx, clues)).is_err());
        assert!(world.try_variable(person, &scene, StateVariableOwner::Game, "mine").is_err());
    }
}

#[test]
fn a_state_variable_belongs_to_something_in_its_own_game() {
    let (world, scene) = World::new();
    let mara = world.add_voice(&scene, "Mara");
    world.act(OLA, |ctx| create_game(ctx, "Another".into())).unwrap();
    let team = world.teams(OLA).into_iter().find(|team| team.game_id != scene.game).unwrap().team_id;
    let elsewhere = world.add_conversation(OLA, team, "Elsewhere");
    assert!(world.try_variable(OLA, &elsewhere, StateVariableOwner::Voice(mara), "trust").is_err());
    assert!(world.try_variable(OLA, &elsewhere, StateVariableOwner::Conversation(scene.conversation), "x").is_err());
    assert!(world.voices(OLA, &elsewhere).is_empty());
}

#[test]
fn names_are_unique_only_within_what_a_state_variable_belongs_to() {
    let (world, scene) = World::new();
    let (mara, ivo) = (world.add_voice(&scene, "Mara"), world.add_voice(&scene, "Ivo"));
    for owner in [
        StateVariableOwner::Voice(mara),
        StateVariableOwner::Voice(ivo),
        StateVariableOwner::Game,
        StateVariableOwner::Conversation(scene.conversation),
    ] {
        world.add_variable(&scene, owner.clone(), "trust");
        assert!(world.try_variable(OLA, &scene, owner, " Trust ").is_err());
    }
    for name in ["", " ", "2nd", "with space", "tröst", "a-b"] {
        assert!(world.try_variable(OLA, &scene, StateVariableOwner::Game, name).is_err(), "accepted {name:?}");
    }
}

#[test]
fn a_deleted_state_variable_gives_up_its_name() {
    let (world, scene) = World::new();
    let old = world.add_variable(&scene, StateVariableOwner::Game, "trust");
    world.act(OLA, |ctx| delete_state_variable(ctx, old)).unwrap();
    let new = world.add_variable(&scene, StateVariableOwner::Game, "trust");
    assert!(world.act(OLA, |ctx| restore_state_variable(ctx, old)).is_err());

    let rename = |name: &str| StateVariableChange { name: Some(name.into()), ..SAME };
    world.act(OLA, |ctx| update_state_variable(ctx, new, rename("faith"))).unwrap();
    world.act(OLA, |ctx| restore_state_variable(ctx, old)).unwrap();
    assert!(world.act(OLA, |ctx| update_state_variable(ctx, new, rename("TRUST"))).is_err());
    world.act(OLA, |ctx| update_state_variable(ctx, new, rename("Faith"))).unwrap();
}

#[test]
fn a_default_has_to_fit() {
    use StateValue::{Boolean, Number, Text};
    let (world, scene) = World::new();
    let own = StateVariableOwner::Conversation(scene.conversation);
    let create = |value_type, values: &[&str], default, auto_reset, owner: &StateVariableOwner| {
        let name = format!("v{}", world.variables(OLA, &scene).len());
        world.act(OLA, |ctx| {
            let values = values.iter().map(|value| value.to_string()).collect();
            create_state_variable(ctx, scene.game, owner.clone(), name, value_type, values, default, auto_reset, None)
        })
    };
    for (value_type, values, default) in [
        (StateVariableType::Boolean, &[][..], Number(1.0)),
        (StateVariableType::Number, &[], Text("1".into())),
        (StateVariableType::Number, &[], Number(f64::NAN)),
        (StateVariableType::Text, &[], Boolean(true)),
        (StateVariableType::Text, &["a"], Text("a".into())),
        (StateVariableType::Enum, &[], Text("".into())),
        (StateVariableType::Enum, &["calm"], Text("tense".into())),
        (StateVariableType::Enum, &["calm", "Calm"], Text("calm".into())),
    ] {
        assert!(create(value_type, values, default.clone(), false, &own).is_err(), "{value_type:?} {values:?} {default:?}");
    }
    assert!(create(StateVariableType::Boolean, &[], Boolean(true), true, &StateVariableOwner::Game).is_err());
    create(StateVariableType::Boolean, &[], Boolean(true), true, &own).unwrap();
    create(StateVariableType::Enum, &[" calm ", "", "tense"], Text("calm".into()), false, &own).unwrap();

    let mood = world.variables(OLA, &scene).pop().unwrap();
    assert_eq!(mood.enum_values, ["calm", "tense"]);
    let values = |values: &[&str]| Some(values.iter().map(|value| value.to_string()).collect());
    let change = StateVariableChange { enum_values: values(&["tense"]), ..SAME };
    assert!(world.act(OLA, |ctx| update_state_variable(ctx, mood.state_variable_id, change.clone())).is_err());
    let change = StateVariableChange { default_value: Some(Text("tense".into())), ..change };
    world.act(OLA, |ctx| update_state_variable(ctx, mood.state_variable_id, change)).unwrap();
}

// ---- Presence ----

#[test]
fn presence_on_what_the_game_shares_is_seen_across_it_but_the_rest_is_not() {
    let (world, scene) = World::new();
    let audio = world.add_team(scene.game, "Audio");
    world.join(ANA, audio, Write);
    let theirs = world.add_conversation(ANA, audio, "Radio Play");
    let mara = world.add_voice(&scene, "Mara");
    let trust = world.add_variable(&scene, StateVariableOwner::Voice(mara), "trust");
    let heard = world.add_variable(&scene, StateVariableOwner::Conversation(scene.conversation), "heard");
    let seen_by_ana = || conversation_presence(&world.view(ANA), theirs.conversation).len();
    let seen_by_ola = || conversation_presence(&world.view(OLA), scene.conversation).len();

    for (place, elsewhere) in [
        (at(PresenceSubject::Voice(mara), "name"), 1),
        (at(PresenceSubject::StateVariable(trust), "name"), 1),
        (at(PresenceSubject::StateVariable(heard), "name"), 0),
        (at(PresenceSubject::Conversation(scene.conversation), "start"), 0),
        (in_text(&scene, 0, 0), 0),
        (None, 0),
    ] {
        world.act(OLA, |ctx| publish_presence(ctx, scene.conversation, place.clone())).unwrap();
        assert_eq!(seen_by_ana(), elsewhere, "{place:?}");
        assert_eq!(seen_by_ola(), place.is_some() as usize, "{place:?}");
    }

    // Ana can't claim to be in what isn't hers, or in a Conversation she can't open.
    for place in [at(PresenceSubject::StateVariable(heard), "name"), in_text(&scene, 0, 0), at(PresenceSubject::Voice(99), "name"), at(PresenceSubject::Conversation(scene.conversation), "start")] {
        assert!(world.act(ANA, |ctx| publish_presence(ctx, theirs.conversation, place)).is_err());
    }
    let on_mara = || at(PresenceSubject::Voice(mara), "name");
    assert!(world.act(ANA, |ctx| publish_presence(ctx, scene.conversation, on_mara())).is_err());
    assert!(world.act(OLA, |ctx| publish_presence(ctx, theirs.conversation, in_text(&scene, 0, 0))).is_err());
}

#[test]
fn presence_on_a_voice_takes_write_and_ends_with_it() {
    let (world, scene) = World::new();
    let ana = world.join(ANA, scene.team, Read);
    let mara = world.add_voice(&scene, "Mara");
    let publish = || world.act(ANA, |ctx| publish_presence(ctx, scene.conversation, at(PresenceSubject::Voice(mara), "name")));
    assert!(publish().is_err());
    world.act(OLA, |ctx| set_team_member_role(ctx, scene.team, ana, Writer)).unwrap();
    publish().unwrap();
    assert_eq!(conversation_presence(&world.view(OLA), scene.conversation).len(), 1);
    world.act(OLA, |ctx| set_team_member_role(ctx, scene.team, ana, Reader)).unwrap();
    assert!(conversation_presence(&world.view(OLA), scene.conversation).is_empty());
}

// ---- Identifiers ----

fn identifiers(voices: Vec<ConversationVoice>) -> Vec<String> {
    let mut voices = voices;
    voices.sort_by_key(|voice| voice.voice_id);
    voices.into_iter().map(|voice| voice.identifier).collect()
}

#[test]
fn voices_can_share_a_name_but_not_an_identifier() {
    let (world, scene) = World::new();
    let first = world.add_voice(&scene, "Guard");
    let second = world.add_voice(&scene, "Guard");
    assert_eq!(identifiers(world.voices(OLA, &scene)), ["guard", "guard2"]);

    let identify = |voice, identifier: &str| {
        world.act(OLA, |ctx| update_voice(ctx, voice, VoiceChange { identifier: Some(identifier.into()), ..NO_CHANGE }))
    };
    assert_eq!(identify(second, "GUARD"), Err("The Voice \"Guard\" already uses the identifier \"guard\".".into()));
    assert!(identify(second, "gate guard").is_err());
    identify(second, "gate_guard").unwrap();
    // Its own, written differently.
    identify(first, "Guard").unwrap();
    // A new name leaves it alone.
    world.act(OLA, |ctx| update_voice(ctx, first, VoiceChange { name: Some("Captain".into()), ..NO_CHANGE })).unwrap();
    assert_eq!(identifiers(world.voices(OLA, &scene)), ["Guard", "gate_guard"]);
}

#[test]
fn a_new_voice_can_come_with_an_identifier() {
    let (world, scene) = World::new();
    let create = |identifier: &str| {
        world.act(OLA, |ctx| {
            create_voice(ctx, scene.game, "Guard".into(), Some(identifier.into()), None, "#5cb0d6".into(), None)
        })
    };
    create("tower_guard").unwrap();
    assert!(create("Tower_Guard").is_err());
    assert!(create("tower guard").is_err());
    create(" ").unwrap();
    assert_eq!(identifiers(world.voices(OLA, &scene)), ["tower_guard", "guard"]);
}

#[test]
fn a_deleted_voice_gives_up_its_identifier() {
    let (world, scene) = World::new();
    let first = world.add_voice(&scene, "Guard");
    world.act(OLA, |ctx| delete_voice(ctx, first)).unwrap();
    let second = world.add_voice(&scene, "Guard");
    assert_eq!(identifiers(world.voices(OLA, &scene)), ["guard", "guard"]);
    assert!(world.act(OLA, |ctx| restore_voice(ctx, first)).is_err());
    world
        .act(OLA, |ctx| update_voice(ctx, second, VoiceChange { identifier: Some("new_guard".into()), ..NO_CHANGE }))
        .unwrap();
    world.act(OLA, |ctx| restore_voice(ctx, first)).unwrap();
}

#[test]
fn a_conversations_identifier_is_unique_across_the_games_teams() {
    let (world, scene) = World::new();
    let audio = world.add_team(scene.game, "Audio");
    world.join(ANA, audio, Write);
    let theirs = world.add_conversation(ANA, audio, "Dockside");
    let identifier = |person, scene: &Scene| world.open(person, scene.conversation).unwrap().identifier;
    let identify = |person, scene: &Scene, identifier: &str| {
        world.act(person, |ctx| set_conversation_identifier(ctx, scene.conversation, identifier.into()))
    };
    assert_eq!((identifier(OLA, &scene), identifier(ANA, &theirs)), ("dockside".into(), "dockside2".into()));

    // Ana may not know what the other Team calls theirs.
    assert_eq!(identify(ANA, &theirs, "Dockside"), Err("This identifier is being used by another Team.".into()));
    world.share(&scene, audio, Read);
    assert_eq!(
        identify(ANA, &theirs, "dockside"),
        Err("The Conversation \"Dockside\" already uses the identifier \"dockside\".".into())
    );
    assert_eq!(identify(ANA, &scene, "mine"), Err(READ_ONLY.into()));
    assert_eq!(identify(STRANGER, &scene, "mine"), Err(NO_ACCESS.into()));

    identify(ANA, &theirs, " radio_play ").unwrap();
    world.edit(ANA, &theirs, vec![Edit::Rename("Finale".into())]).unwrap();
    assert_eq!(identifier(ANA, &theirs), "radio_play");

    // Another Game has its own.
    world.act(BEN, |ctx| create_game(ctx, "Elsewhere".into())).unwrap();
    let elsewhere = world.add_conversation(BEN, world.teams(BEN)[0].team_id, "Dockside");
    assert_eq!(identifier(BEN, &elsewhere), "dockside");
}

#[test]
fn a_response_option_is_locked_unless_the_writer_hides_it() {
    let (world, scene) = World::new();
    assert!(!world.option(&scene).hide_when_unmet);
    world.edit(OLA, &scene, vec![option(ResponseOptionChange::HideWhenUnmet(true))]).unwrap();
    assert!(world.option(&scene).hide_when_unmet);
}

// ---- Team Releases ----

const CANT_RELEASE: &str = "This Team doesn't exist or you can't make its releases.";

/// A Yjs update that writes "a".
const WRITES_A: &[u8] = &[1, 1, 0x8c, 0xf2, 0xfa, 0xaa, 6, 0, 4, 1, 4, b't', b'e', b'x', b't', 1, b'a', 0];

fn writes(scene: &Scene, update: &[u8]) -> Vec<Edit> {
    vec![node(scene.passage, NodeChange::Text(update.to_vec()))]
}

fn copied(content: &ConversationContent, node_id: u64) -> &NodeCopy {
    content.nodes.iter().find(|node| node.node_id == node_id).unwrap()
}

#[test]
fn a_team_release_never_changes() {
    let (world, scene) = World::new();
    let voice = world.add_voice(&scene, "Mara");
    let mood = world.add_variable(&scene, StateVariableOwner::Conversation(scene.conversation), "mood");
    world.add_variable(&scene, StateVariableOwner::Game, "days");
    world.edit(OLA, &scene, writes(&scene, WRITES_A)).unwrap();
    world
        .edit(OLA, &scene, vec![
            node(scene.passage, NodeChange::Voice(Some(voice))),
            link(scene.passage, Outlet::Next, Some(OPTIONS)),
            option(ResponseOptionChange::Text(WRITES_A.to_vec())),
            option(ResponseOptionChange::Place(2.0)),
            option(ResponseOptionChange::Next(Some(SECOND))),
            option_of(502, ResponseOptionChange::Create(OPTIONS)),
            option_of(502, ResponseOptionChange::Place(1.0)),
            new(SECOND, empty_passage()),
            node(SECOND, NodeChange::Delete),
        ])
        .unwrap();
    world.act(OLA, |ctx| make_team_release(ctx, scene.team, Some(" Demo ".into()), Some("  ".into()))).unwrap();

    let releases = world.releases(OLA);
    let [release] = &releases[..] else { panic!("{releases:?}") };
    assert_eq!((release.number, release.name.as_deref(), &release.notes), (1, Some("Demo"), &None));
    assert_eq!(release.made_by, "Developer #1");
    let before = world.released(OLA, release);
    let [content] = &before[..] else { panic!("{before:?}") };
    assert_eq!((&*content.conversation.name, content.conversation.start), ("Dockside", Some(scene.passage)));
    // Without the deleted one, and nothing leads to it.
    assert_eq!(content.nodes.len(), 2);
    let (first, options) = (copied(content, scene.passage), copied(content, OPTIONS));
    assert_eq!((&*first.text, first.damaged), ("a", false));
    assert_eq!(first.content, NodeContent::Passage(PassageNode { voice_id: Some(voice), next: Some(OPTIONS) }));
    let each = options.options.iter().map(|each| (each.response_option_id, &*each.text, each.next)).collect::<Vec<_>>();
    assert_eq!(each, [(502, "", None), (OPTION, "a", None)]);
    // The Game's own are the same for every release, so it has none of them.
    assert_eq!(content.state_variables.iter().map(|each| each.state_variable_id).collect::<Vec<_>>(), [mood]);

    world
        .edit(OLA, &scene, vec![
            Edit::Rename("Elsewhere".into()),
            node(scene.passage, NodeChange::Name("Changed".into())),
            node(OPTIONS, NodeChange::Delete),
        ])
        .unwrap();
    world.act(OLA, |ctx| delete_state_variable(ctx, mood)).unwrap();
    world.release(OLA, scene.team).unwrap();
    let releases = world.releases(OLA);
    assert_eq!(releases.iter().map(|release| release.number).collect::<Vec<_>>(), [1, 2]);
    assert_eq!(world.released(OLA, &releases[0]), before);
    let after = &world.released(OLA, &releases[1])[0];
    assert_eq!((&*after.conversation.name, &*after.nodes[0].name), ("Elsewhere", "Changed"));
    assert!(after.nodes.len() == 1 && after.state_variables.is_empty());
}

#[test]
fn a_damaged_text_is_released_as_what_is_left_of_it() {
    let (world, scene) = World::new();
    world.edit(OLA, &scene, [writes(&scene, WRITES_A), writes(&scene, &[9, 9, 9])].concat()).unwrap();
    world.release(OLA, scene.team).unwrap();
    let content = &world.released(OLA, &world.releases(OLA)[0])[0];
    let first = copied(content, scene.passage);
    assert_eq!((&*first.text, first.damaged), ("a", true));
}

#[test]
fn only_what_changed_is_copied_again() {
    let (world, scene) = World::new();
    let other = world.add_conversation(OLA, scene.team, "Lighthouse");
    world.release(OLA, scene.team).unwrap();
    world.edit(OLA, &other, vec![node(other.passage, NodeChange::Name("Up".into()))]).unwrap();
    world.release(OLA, scene.team).unwrap();
    let copies = |release: &MyTeamRelease| release.conversations.iter().map(|each| each.conversation_copy_id).collect::<Vec<_>>();
    let releases = world.releases(OLA);
    let (first, second) = (copies(&releases[0]), copies(&releases[1]));
    assert_eq!((first.len(), second.len()), (2, 2));
    assert_eq!(first[0], second[0]);
    assert_ne!(first[1], second[1]);
}

#[test]
fn a_preview_says_what_is_new_or_changed() {
    let (world, scene) = World::new();
    let status = |person| {
        let preview = world.preview(person, scene.team).unwrap();
        preview.into_iter().map(|each| (each.content.conversation.name, each.since_last_release)).collect::<Vec<_>>()
    };
    assert_eq!(status(OLA), [("Dockside".to_string(), SinceLastRelease::New)]);
    world.release(OLA, scene.team).unwrap();
    assert_eq!(status(OLA), [("Dockside".to_string(), SinceLastRelease::Unchanged)]);

    // Players don't see where it is on the canvas.
    let moved = NodeChange::Position(Position { x: 5.0, y: 5.0 });
    world.edit(OLA, &scene, vec![node(scene.passage, moved)]).unwrap();
    assert_eq!(status(OLA), [("Dockside".to_string(), SinceLastRelease::Unchanged)]);

    world.edit(OLA, &scene, writes(&scene, WRITES_A)).unwrap();
    world.add_conversation(OLA, scene.team, "Lighthouse");
    let expected = [("Dockside".to_string(), SinceLastRelease::Changed), ("Lighthouse".to_string(), SinceLastRelease::New)];
    assert_eq!(status(OLA), expected);
    assert_eq!(world.releases(OLA).len(), 1);
}

#[test]
fn only_those_who_are_allowed_make_a_teams_releases() {
    let (world, scene) = World::new();
    let ana = world.join(ANA, scene.team, Read);
    let ben = world.join(BEN, scene.team, Write);
    let refused = Err(CANT_RELEASE.to_string());
    for person in [ANA, BEN, STRANGER] {
        assert_eq!(world.release(person, scene.team), refused);
        assert_eq!(world.preview(person, scene.team).err(), refused.clone().err());
    }
    // Members can't allow themselves or each other.
    assert!(world.allow_release(ANA, scene.team, ana, true).is_err());
    assert!(world.allow_release(BEN, scene.team, ana, true).is_err());

    // Read is enough.
    world.allow_release(OLA, scene.team, ana, true).unwrap();
    assert!(world.teams(ANA)[0].can_release && !world.teams(BEN)[0].can_release);
    world.release(ANA, scene.team).unwrap();
    assert!(world.preview(ANA, scene.team).is_ok());
    assert_eq!(world.edit(ANA, &scene, vec![]), Err(READ_ONLY.to_string()));
    assert_eq!(world.release(BEN, scene.team), refused);

    // It's about one Team, and ends with their place on it.
    let other = world.add_team(scene.game, "Other");
    world.add_conversation(OLA, other, "Elsewhere");
    world.join(ANA, other, Write);
    assert_eq!(world.release(ANA, other), refused);
    world.act(OLA, |ctx| remove_team_member(ctx, scene.team, ana)).unwrap();
    world.join(ANA, scene.team, Read);
    assert_eq!(world.release(ANA, scene.team), refused);

    world.allow_release(OLA, scene.team, ben, true).unwrap();
    world.allow_release(OLA, scene.team, ben, false).unwrap();
    assert_eq!(world.release(BEN, scene.team), refused);
    // An owner always may.
    world.act(OLA, |ctx| set_team_member_role(ctx, scene.team, ben, Owner)).unwrap();
    assert!(world.members(BEN, scene.team).iter().any(|member| member.is_me && member.can_release));
    world.release(BEN, scene.team).unwrap();
}

#[test]
fn owning_a_game_is_not_enough_to_release_for_its_teams() {
    let (world, scene) = World::new();
    let ana = world.join(ANA, scene.team, Write);
    let me = world.user_id(OLA, scene.team);
    world.act(OLA, |ctx| remove_team_member(ctx, scene.team, me)).unwrap();
    assert_eq!(world.release(OLA, scene.team), Err(CANT_RELEASE.to_string()));
    assert!(world.preview(OLA, scene.team).is_err());

    // They still manage the Team, so can let others.
    world.allow_release(OLA, scene.team, ana, true).unwrap();
    world.release(ANA, scene.team).unwrap();
    // And see what's released, but still not the Conversation.
    assert_eq!(world.released(OLA, &world.releases(OLA)[0]).len(), 1);
    assert_eq!(game_voices(&world.view(OLA), scene.game).len(), 0);
    world.assert_shut_out(OLA, &scene);
}

#[test]
fn everyone_on_the_game_can_read_a_release_and_nobody_else() {
    let (world, scene) = World::new();
    let voice = world.add_voice(&scene, "Mara");
    let days = world.add_variable(&scene, StateVariableOwner::Game, "days");
    world.add_variable(&scene, StateVariableOwner::Conversation(scene.conversation), "mood");
    // Ana is on another Team, which has nothing yet.
    let other = world.add_team(scene.game, "Other");
    world.join(ANA, other, Read);
    world.release(OLA, scene.team).unwrap();

    let release = &world.releases(ANA)[0];
    assert_eq!(world.released(ANA, release).len(), 1);
    world.assert_shut_out(ANA, &scene);
    let view = world.view(ANA);
    assert_eq!(game_voices(&view, scene.game).iter().map(|each| each.voice.voice_id).collect::<Vec<_>>(), [voice]);
    let shared = game_state_variables(&view, scene.game);
    assert_eq!(shared.iter().map(|each| each.state_variable_id).collect::<Vec<_>>(), [days]);

    assert!(world.releases(STRANGER).is_empty());
    assert!(world.released(STRANGER, release).is_empty());
    assert!(game_voices(&world.view(STRANGER), scene.game).is_empty());
    assert!(game_state_variables(&world.view(STRANGER), scene.game).is_empty());
}

#[test]
fn a_release_leaves_out_what_other_teams_own() {
    let (world, scene) = World::new();
    let other = world.add_team(scene.game, "Other");
    world.share(&scene, other, Write);
    assert!(world.release(OLA, other).is_err_and(|why| why.contains("no Conversations")));
    let own = world.add_conversation(OLA, other, "Elsewhere");
    world.release(OLA, other).unwrap();
    let releases = world.releases(OLA);
    assert_eq!(releases.len(), 1);
    // Each Team counts its own.
    assert_eq!((releases[0].team_id, releases[0].number), (other, 1));
    assert_eq!(releases[0].conversations.iter().map(|each| each.conversation_id).collect::<Vec<_>>(), [own.conversation]);
}

#[test]
fn a_release_can_be_described_again_by_those_who_may_make_them() {
    let (world, scene) = World::new();
    world.join(ANA, scene.team, Write);
    world.release(OLA, scene.team).unwrap();
    let id = world.releases(OLA)[0].team_release_id;
    let describe = |person, name: &str| {
        world.act(person, |ctx| describe_team_release(ctx, id, Some(name.into()), Some("Two\nlines".into())))
    };
    assert_eq!(describe(ANA, "Mine"), Err(CANT_RELEASE.to_string()));
    assert!(describe(OLA, &"x".repeat(81)).is_err());
    describe(OLA, "Demo").unwrap();
    let release = &world.releases(ANA)[0];
    assert_eq!((release.name.as_deref(), release.notes.as_deref()), (Some("Demo"), Some("Two\nlines")));
}

#[test]
fn a_release_tells_that_an_identifier_changed_since() {
    let (world, scene) = World::new();
    world.release(OLA, scene.team).unwrap();
    let released = || world.releases(OLA).remove(0).conversations.remove(0);
    let before = released();
    assert_eq!((&*before.identifier, before.current_identifier.as_deref()), ("dockside", Some("dockside")));
    assert_eq!(before.identified_at, None);
    world.act(OLA, |ctx| set_conversation_identifier(ctx, scene.conversation, "dockside".into())).unwrap();
    assert_eq!(released().identified_at, None);
    world.act(OLA, |ctx| set_conversation_identifier(ctx, scene.conversation, "pier".into())).unwrap();
    let after = released();
    assert_eq!((&*after.identifier, after.current_identifier.as_deref()), ("dockside", Some("pier")));
    assert!(after.identified_at.is_some());
}

#[test]
fn a_pull_gets_what_a_release_would_have_with_access() {
    let (world, scene) = World::new();
    world.edit(OLA, &scene, writes(&scene, WRITES_A)).unwrap();
    let now = |person| conversation_content(&world.view(person), scene.conversation);
    let content = now(OLA).unwrap();
    assert!(!content.nodes.is_empty());
    assert_eq!(vec![content.clone()], world.preview(OLA, scene.team).unwrap().into_iter().map(|each| each.content).collect::<Vec<_>>());
    world.release(OLA, scene.team).unwrap();
    assert_eq!(world.released(OLA, &world.releases(OLA)[0])[0].conversation.changed_at, content.conversation.changed_at);
    // A release being readable doesn't make what's written since readable too.
    world.join(ANA, world.add_team(scene.game, "Other"), Read);
    assert_eq!([now(ANA), now(STRANGER)], [None, None]);
}

#[test]
fn a_copy_says_when_anything_in_it_last_changed() {
    let (world, scene) = World::new();
    let changed_at = |release: usize| world.released(OLA, &world.releases(OLA)[release])[0].conversation.changed_at;
    let mut last = None;
    for (number, edits) in [
        writes(&scene, WRITES_A),
        vec![option(ResponseOptionChange::ToneTag(Some("Calm".into())))],
        vec![option(ResponseOptionChange::Delete)],
        vec![new(SECOND, empty_passage())],
        vec![node(SECOND, NodeChange::Delete)],
        vec![Edit::SetStart(None)],
    ]
    .into_iter()
    .enumerate()
    {
        world.0.clock.advance(Duration::from_secs(60).into());
        world.edit(OLA, &scene, edits).unwrap();
        world.release(OLA, scene.team).unwrap();
        assert!(Some(changed_at(number)) > last);
        last = Some(changed_at(number));
    }
}

const CANT_RELEASE_GAME: &str = "This Game doesn't exist or you can't make its releases.";

impl World {
    /// Combines Team Releases, and makes new ones for some Teams first.
    fn release_game(&self, person: Person, game: u64, team_releases: Vec<u64>, release_now: Vec<u64>) -> Outcome {
        self.act(person, |ctx| make_game_release(ctx, game, None, None, team_releases, release_now))
    }

    fn game_releases(&self, person: Person) -> Vec<MyGameRelease> {
        let mut releases = list_game_releases(&self.view(person));
        releases.sort_by_key(|release| release.number);
        releases
    }

    fn definitions(&self, person: Person, release: &MyGameRelease) -> Option<ReleasedDefinitions> {
        released_definitions(&self.view(person), release.game_release_id)
    }

    fn allow_game_release(&self, by: Person, game: u64, user: u64, can_release: bool) -> Outcome {
        self.act(by, |ctx| set_can_release_game(ctx, game, user, can_release))
    }
}

#[test]
fn a_game_release_never_changes() {
    let (world, scene) = World::new();
    let mara = world.add_voice(&scene, "Mara");
    let ghost = world.add_voice(&scene, "Ghost");
    let unused = world.add_voice(&scene, "Unused");
    world.add_variable(&scene, StateVariableOwner::Game, "days");
    world.add_variable(&scene, StateVariableOwner::Voice(mara), "trust");
    world.add_variable(&scene, StateVariableOwner::Voice(ghost), "fear");
    world.add_variable(&scene, StateVariableOwner::Conversation(scene.conversation), "mood");
    let gone = world.add_variable(&scene, StateVariableOwner::Game, "gone");
    world.edit(OLA, &scene, vec![node(scene.passage, NodeChange::Voice(Some(ghost)))]).unwrap();
    for voice in [ghost, unused] {
        world.act(OLA, |ctx| delete_voice(ctx, voice)).unwrap();
    }
    world.act(OLA, |ctx| delete_state_variable(ctx, gone)).unwrap();
    world.release(OLA, scene.team).unwrap();
    let team_release = world.releases(OLA)[0].team_release_id;
    // After the Team Release, but before the Game Release.
    world.act(OLA, |ctx| set_conversation_identifier(ctx, scene.conversation, "harbor".into())).unwrap();
    world
        .act(OLA, |ctx| make_game_release(ctx, scene.game, Some(" Demo ".into()), Some(" ".into()), vec![team_release], vec![]))
        .unwrap();

    let releases = world.game_releases(OLA);
    let [release] = &releases[..] else { panic!("{releases:?}") };
    assert_eq!((release.number, release.name.as_deref(), &release.notes), (1, Some("Demo"), &None));
    assert_eq!((release.made_by.as_str(), &release.team_release_ids[..]), ("Developer #1", &[team_release][..]));
    assert_eq!(release.conversations.iter().map(|each| each.identifier.as_str()).collect::<Vec<_>>(), ["harbor"]);
    let look = || {
        let definitions = world.definitions(OLA, release).unwrap();
        let voices: Vec<_> = definitions.voices.into_iter().map(|each| (each.name, each.identifier, each.deleted)).collect();
        let variables: Vec<_> = definitions.state_variables.into_iter().map(|each| each.name).collect();
        (voices, variables)
    };
    // A deleted Voice only comes along while something still has it, as in a Pull.
    let voices = vec![("Mara".to_string(), "mara".to_string(), false), ("Ghost".to_string(), "ghost".to_string(), true)];
    let before = (voices, vec!["days".to_string(), "trust".to_string()]);
    assert_eq!(look(), before);

    let change = VoiceChange { name: Some("Ida".into()), identifier: Some("ida".into()), ..NO_CHANGE };
    world.act(OLA, |ctx| update_voice(ctx, mara, change)).unwrap();
    world.act(OLA, |ctx| delete_voice(ctx, mara)).unwrap();
    world.act(OLA, |ctx| set_conversation_identifier(ctx, scene.conversation, "pier".into())).unwrap();
    assert_eq!(look(), before);
    assert_eq!(world.game_releases(OLA)[0].conversations, release.conversations);

    world.release_game(OLA, scene.game, vec![team_release], vec![]).unwrap();
    assert_eq!(world.game_releases(OLA)[1].number, 2);
    assert_eq!(world.game_releases(OLA)[1].conversations[0].identifier, "pier");
}

#[test]
fn a_game_release_has_one_team_release_of_each_team_it_includes() {
    let (world, scene) = World::new();
    let other = world.add_team(scene.game, "Other");
    world.add_conversation(OLA, other, "Lighthouse");
    for team in [scene.team, scene.team, other] {
        world.edit(OLA, &scene, text(&scene, 1)).unwrap();
        world.release(OLA, team).unwrap();
    }
    let ids: Vec<u64> = world.releases(OLA).iter().map(|release| release.team_release_id).collect();
    let [old, new, theirs] = ids[..] else { panic!("{ids:?}") };

    // Someone else's Game.
    world.act(STRANGER, |ctx| create_game(ctx, "Elsewhere".into())).unwrap();
    let elsewhere = world.teams(STRANGER)[0].team_id;
    world.add_conversation(STRANGER, elsewhere, "Far away");
    world.release(STRANGER, elsewhere).unwrap();
    let foreign = world.releases(STRANGER)[0].team_release_id;

    for (team_releases, release_now) in [
        (vec![], vec![]),
        (vec![old, new], vec![]),
        (vec![old, old], vec![]),
        (vec![old], vec![scene.team]),
        (vec![], vec![scene.team, scene.team]),
        (vec![old, foreign], vec![]),
        (vec![old, 999], vec![]),
        (vec![old], vec![elsewhere]),
    ] {
        assert!(world.release_game(OLA, scene.game, team_releases.clone(), release_now.clone()).is_err(), "{team_releases:?} {release_now:?}");
    }
    assert!(world.game_releases(OLA).is_empty());
    assert_eq!(world.releases(OLA).len(), 3);

    world.release_game(OLA, scene.game, vec![theirs, old], vec![]).unwrap();
    world.release_game(OLA, scene.game, vec![new], vec![]).unwrap();
    let releases = world.game_releases(OLA);
    assert_eq!(releases[0].team_release_ids, [old, theirs]);
    assert_eq!(releases[0].conversations.len(), 2);
    assert_eq!(releases[1].team_release_ids, [new]);
}

#[test]
fn teams_can_be_released_along_with_the_game() {
    let (world, scene) = World::new();
    let add_text = || world.edit(OLA, &scene, text(&scene, 1)).unwrap();
    add_text();
    world.release_game(OLA, scene.game, vec![], vec![scene.team]).unwrap();
    let made = world.releases(OLA);
    assert_eq!((made.len(), made[0].number, &made[0].name), (1, 1, &None));

    // Nothing that a player would notice changed, so it's the same Team Release again.
    world.edit(OLA, &scene, vec![node(scene.passage, NodeChange::Position(Position { x: 5.0, y: 5.0 }))]).unwrap();
    world.release_game(OLA, scene.game, vec![], vec![scene.team]).unwrap();
    assert_eq!(world.releases(OLA).len(), 1);

    world.edit(OLA, &scene, vec![node(scene.passage, NodeChange::Name("Pier".into()))]).unwrap();
    world.release_game(OLA, scene.game, vec![], vec![scene.team]).unwrap();
    let teams = world.releases(OLA);
    assert_eq!(teams.iter().map(|release| release.number).collect::<Vec<_>>(), [1, 2]);
    let used: Vec<_> = world.game_releases(OLA).into_iter().flat_map(|release| release.team_release_ids).collect();
    assert_eq!(used, [teams[0].team_release_id, teams[0].team_release_id, teams[1].team_release_id]);
}

#[test]
fn only_those_who_are_allowed_make_a_games_releases() {
    let (world, scene) = World::new();
    let ana = world.join(ANA, scene.team, Read);
    let ben = world.join(BEN, scene.team, Write);
    let me = world.user_id(OLA, scene.team);
    world.release(OLA, scene.team).unwrap();
    let id = world.releases(OLA)[0].team_release_id;
    let make = |person| world.release_game(person, scene.game, vec![id], vec![]);
    let refused = Err(CANT_RELEASE_GAME.to_string());
    for person in [ANA, BEN, STRANGER] {
        assert_eq!(make(person), refused);
    }

    // Making a Team's releases is something else, and so is owning a Team.
    world.act(OLA, |ctx| set_team_member_role(ctx, scene.team, ben, Owner)).unwrap();
    assert_eq!(make(BEN), refused);
    assert!(world.allow_game_release(BEN, scene.game, ana, true).is_err());
    let stranger = world.0.with_reducer_tx(world.auth(STRANGER), |ctx| ctx.require_authed_user(ctx.sender())).unwrap().user_id;
    assert!(world.allow_game_release(OLA, scene.game, stranger, true).is_err());

    world.allow_game_release(OLA, scene.game, ana, true).unwrap();
    world.allow_game_release(OLA, scene.game, ana, true).unwrap();
    make(ANA).unwrap();
    // That doesn't let them release for a Team.
    assert_eq!(world.release_game(ANA, scene.game, vec![], vec![scene.team]), Err(CANT_RELEASE.to_string()));
    let allowed = |person| list_game_releasers(&world.view(person));
    assert_eq!(allowed(OLA), [MyGameReleaser { game_id: scene.game, user_id: ana, is_me: false }]);
    assert_eq!(allowed(ANA), [MyGameReleaser { game_id: scene.game, user_id: ana, is_me: true }]);
    assert!(allowed(BEN).is_empty() && allowed(STRANGER).is_empty());

    // It lasts until they leave their last Team in the Game, and doesn't come back with a new one.
    let other = world.add_team(scene.game, "Other");
    world.join(ANA, other, Read);
    world.act(OLA, |ctx| remove_team_member(ctx, scene.team, ana)).unwrap();
    make(ANA).unwrap();
    world.act(ANA, |ctx| remove_team_member(ctx, other, ana)).unwrap();
    assert_eq!(make(ANA), refused);
    world.join(ANA, other, Write);
    assert_eq!(make(ANA), refused);
    assert!(allowed(OLA).is_empty());

    world.allow_game_release(OLA, scene.game, ben, true).unwrap();
    world.allow_game_release(OLA, scene.game, ben, false).unwrap();
    assert_eq!(make(BEN), refused);

    // The Game's owner needs no Team for it.
    world.act(OLA, |ctx| remove_team_member(ctx, scene.team, me)).unwrap();
    make(OLA).unwrap();
}

#[test]
fn everyone_on_the_game_can_read_a_game_release_and_only_some_describe_it() {
    let (world, scene) = World::new();
    world.add_voice(&scene, "Mara");
    let other = world.add_team(scene.game, "Other");
    world.join(ANA, other, Read);
    world.release_game(OLA, scene.game, vec![], vec![scene.team]).unwrap();
    let release = world.game_releases(ANA).pop().unwrap();
    assert_eq!(world.definitions(ANA, &release).unwrap().voices.len(), 1);
    assert!(released_conversation(&world.view(ANA), release.conversations[0].conversation_copy_id).is_some());
    assert!(world.game_releases(STRANGER).is_empty());
    assert!(world.definitions(STRANGER, &release).is_none());

    let describe = |person, name: &str| {
        world.act(person, |ctx| describe_game_release(ctx, release.game_release_id, Some(name.into()), None))
    };
    assert_eq!(describe(ANA, "Mine"), Err(CANT_RELEASE_GAME.to_string()));
    assert!(describe(OLA, &"x".repeat(81)).is_err());
    describe(OLA, "Demo").unwrap();
    assert_eq!(world.game_releases(ANA)[0].name.as_deref(), Some("Demo"));
}
