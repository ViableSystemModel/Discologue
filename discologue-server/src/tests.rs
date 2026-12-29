//! The Access rules, checked the way the editor meets them: by calling reducers and reading views
//! as different people.

use std::time::Duration;

use spacetimedb::test_utils::{TestAuth, TestContext};
use spacetimedb::{ConnectionId, ReducerContext, Table};

use crate::access::Access::{self, Read, Write};
use crate::conversation::*;
use crate::game::*;
use crate::presence::*;
use crate::state_variable::*;
use crate::team::TeamRole::{Owner, Reader, Writer};
use crate::team::*;
use crate::team_invite::*;
use crate::user::set_profile;
use crate::user_edit_event::UserEditEvent;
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
        world.add_option(&scene);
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
            passage: made.entry_point.unwrap(),
        }
    }

    /// Straight into the table, as no reducer creates Response Options yet.
    fn add_option(&self, scene: &Scene) {
        self.act(OLA, |ctx| {
            ctx.db.passage_option().insert(PassageOption {
                passage_option_id: 0,
                passage_id: scene.passage,
                text: "Wait.".into(),
                condition: None,
                mutations: vec![],
                signals: vec![],
                tone_tag: None,
                target_passage_id: None,
                created: UserEditEvent::now(ctx)?,
                updated: None,
                deleted: None,
            });
            Ok(())
        })
        .unwrap();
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

    fn voices(&self, person: Person, scene: &Scene) -> Vec<ConversationVoice> {
        conversation_voices(&self.view(person), scene.conversation)
    }

    fn variables(&self, person: Person, scene: &Scene) -> Vec<StateVariable> {
        conversation_state_variables(&self.view(person), scene.conversation)
    }

    fn try_voice(&self, person: Person, scene: &Scene, name: &str) -> Outcome {
        self.act(person, |ctx| create_voice(ctx, scene.game, name.into(), None, "#5CB0D6".into(), None))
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
        assert!(conversation_passages(&view, scene.conversation).is_empty());
        assert!(conversation_passage_options(&view, scene.conversation).is_empty());
        assert!(passage_text(&view, scene.passage).is_empty());
        assert!(conversation_presence(&view, scene.conversation).is_empty());
        assert!(conversation_voices(&view, scene.conversation).is_empty());
        assert!(conversation_state_variables(&view, scene.conversation).is_empty());
        self.assert_writes_refused(person, scene, NO_ACCESS);
    }

    fn assert_writes_refused(&self, person: Person, scene: &Scene, message: &str) {
        for outcome in [
            self.act(person, |ctx| append_passage_text_update(ctx, scene.passage, vec![1])),
            self.act(person, |ctx| delete_passage(ctx, scene.passage)),
            self.act(person, |ctx| restore_passage(ctx, scene.passage)),
            self.act(person, |ctx| publish_presence(ctx, scene.conversation, in_text(scene, 0, 0))),
        ] {
            assert_eq!(outcome, Err(message.to_string()));
        }
    }
}

fn at(subject: PresenceSubject, field: &str) -> Option<Place> {
    Some(Place { subject, field: field.into(), anchor: 0, head: 0 })
}

fn in_text(scene: &Scene, anchor: u32, head: u32) -> Option<Place> {
    Some(Place { subject: PresenceSubject::Passage(scene.passage), field: "text".into(), anchor, head })
}

const NO_CHANGE: VoiceChange = VoiceChange { name: None, title: None, color: None, portrait: PortraitChange::Keep };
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
    world.act(OLA, |ctx| append_passage_text_update(ctx, scene.passage, vec![1])).unwrap();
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
    assert!(conversation_passages(&view, scene.conversation).is_empty());
    assert!(list_my_conversations(&view).is_empty());
    assert!(world.act(nobody, |ctx| append_passage_text_update(ctx, scene.passage, vec![1])).is_err());
    assert!(world.act(nobody, |ctx| create_game(ctx, "Mine".into())).is_err());
}

#[test]
fn missing_and_forbidden_look_the_same() {
    let (world, scene) = World::new();
    let forbidden = world.act(STRANGER, |ctx| delete_passage(ctx, scene.passage));
    let missing = world.act(STRANGER, |ctx| delete_passage(ctx, 999));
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
    world.act(OLA, |ctx| append_passage_text_update(ctx, scene.passage, vec![7])).unwrap();
    world.act(OLA, |ctx| publish_presence(ctx, scene.conversation, in_text(&scene, 2, 4))).unwrap();

    let view = world.view(ANA);
    assert_eq!(world.access(ANA, scene.conversation), Some(Read));
    assert_eq!(conversation_passages(&view, scene.conversation).len(), 1);
    assert_eq!(conversation_passage_options(&view, scene.conversation).len(), 1);
    assert_eq!(passage_text(&view, scene.passage)[0].update, vec![7]);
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
fn deleting_and_restoring_a_passage_credits_whoever_did_it() {
    let (world, scene) = World::new();
    let ana = world.join(ANA, scene.team, Write);
    let passage = |world: &World| conversation_passages(&world.view(OLA), scene.conversation).pop().unwrap();

    world.0.clock.advance(Duration::from_secs(5).into());
    world.act(ANA, |ctx| delete_passage(ctx, scene.passage)).unwrap();
    let deleted = passage(&world).deleted.expect("deleted");
    assert_eq!((deleted.by, deleted.at), (ana, world.0.clock.now()));

    world.act(OLA, |ctx| restore_passage(ctx, scene.passage)).unwrap();
    let restored = passage(&world);
    assert_eq!(restored.deleted, None);
    assert_eq!(restored.updated.unwrap().by, world.user_id(OLA, scene.team));
}

#[test]
fn text_typed_into_a_deleted_passage_is_kept() {
    let (world, scene) = World::new();
    world.act(OLA, |ctx| append_passage_text_update(ctx, scene.passage, vec![1])).unwrap();
    world.act(OLA, |ctx| delete_passage(ctx, scene.passage)).unwrap();
    world.act(OLA, |ctx| append_passage_text_update(ctx, scene.passage, vec![2])).unwrap();
    world.act(OLA, |ctx| restore_passage(ctx, scene.passage)).unwrap();
    let updates: Vec<_> = passage_text(&world.view(OLA), scene.passage).into_iter().map(|row| row.update).collect();
    assert_eq!(updates, vec![vec![1], vec![2]]);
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
    assert_eq!(conversation_passages(&world.view(OLA), scene.conversation)[0].voice_id, None);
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
        (in_text(&scene, 0, 0), 0),
        (None, 0),
    ] {
        world.act(OLA, |ctx| publish_presence(ctx, scene.conversation, place.clone())).unwrap();
        assert_eq!(seen_by_ana(), elsewhere, "{place:?}");
        assert_eq!(seen_by_ola(), place.is_some() as usize, "{place:?}");
    }

    // Ana can't claim to be in what isn't hers, or in a Conversation she can't open.
    for place in [at(PresenceSubject::StateVariable(heard), "name"), in_text(&scene, 0, 0), at(PresenceSubject::Voice(99), "name")] {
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
