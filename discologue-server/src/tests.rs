//! The Access rules, checked the way the editor meets them: by calling reducers and reading views
//! as different people.

use std::time::Duration;

use spacetimedb::test_utils::{TestAuth, TestContext};
use spacetimedb::{ConnectionId, ReducerContext, Table};

use crate::access::Access::{self, Read, Write};
use crate::conversation::*;
use crate::game::*;
use crate::team::TeamRole::{Owner, Reader, Writer};
use crate::team::*;
use crate::team_invite::*;
use crate::user::set_profile;
use crate::user_edit_event::UserEditEvent;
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
                repeatable: false,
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
        assert!(conversation_cursors(&view, scene.conversation).is_empty());
        self.assert_writes_refused(person, scene, NO_ACCESS);
    }

    fn assert_writes_refused(&self, person: Person, scene: &Scene, message: &str) {
        for outcome in [
            self.act(person, |ctx| append_passage_text_update(ctx, scene.passage, vec![1])),
            self.act(person, |ctx| delete_passage(ctx, scene.passage)),
            self.act(person, |ctx| restore_passage(ctx, scene.passage)),
            self.act(person, |ctx| publish_passage_cursor(ctx, scene.passage, 0, 0)),
        ] {
            assert_eq!(outcome, Err(message.to_string()));
        }
    }
}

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
    world.act(OLA, |ctx| publish_passage_cursor(ctx, scene.passage, 0, 0)).unwrap();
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
    world.act(OLA, |ctx| publish_passage_cursor(ctx, scene.passage, 2, 4)).unwrap();

    let view = world.view(ANA);
    assert_eq!(world.access(ANA, scene.conversation), Some(Read));
    assert_eq!(conversation_passages(&view, scene.conversation).len(), 1);
    assert_eq!(conversation_passage_options(&view, scene.conversation).len(), 1);
    assert_eq!(passage_text(&view, scene.passage)[0].update, vec![7]);
    assert_eq!(conversation_cursors(&view, scene.conversation).len(), 1);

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
    let cursors = |world: &World| conversation_cursors(&world.view(OLA), scene.conversation);
    world.join(ANA, scene.team, Write);
    world
        .act(ANA, |ctx| set_profile(ctx, Some(" Ana ".into()), Some("javascript:alert(1)".into())))
        .unwrap();
    world.act(ANA, |ctx| publish_passage_cursor(ctx, scene.passage, 1, 1)).unwrap();
    world.act(ANA, |ctx| publish_passage_cursor(ctx, scene.passage, 3, 5)).unwrap();
    let shown = cursors(&world);
    assert_eq!(shown.len(), 1);
    assert_eq!((shown[0].label.as_str(), shown[0].image_url.as_deref()), ("Ana", None));
    assert_eq!((shown[0].anchor, shown[0].head), (3, 5));

    world.act(ANA, |ctx| Ok(identity_disconnected(ctx))).unwrap();
    assert!(cursors(&world).is_empty());
}

#[test]
fn a_cursor_disappears_with_its_owners_write() {
    let (world, scene) = World::new();
    let ana = world.join(ANA, scene.team, Write);
    world.act(ANA, |ctx| publish_passage_cursor(ctx, scene.passage, 1, 1)).unwrap();
    world.act(OLA, |ctx| set_team_member_role(ctx, scene.team, ana, Reader)).unwrap();
    assert!(conversation_cursors(&world.view(OLA), scene.conversation).is_empty());
}

#[test]
fn closing_an_editor_only_hides_its_own_cursor() {
    let (world, scene) = World::new();
    world.join(ANA, scene.team, Write);
    for person in [OLA, ANA] {
        world.act(person, |ctx| publish_passage_cursor(ctx, scene.passage, 1, 1)).unwrap();
    }
    world.act(ANA, |ctx| Ok(identity_disconnected(ctx))).unwrap();
    let shown = conversation_cursors(&world.view(OLA), scene.conversation);
    assert_eq!(shown.len(), 1);
    assert_eq!(shown[0].connection_id, ConnectionId::from_u128(OLA.1));
}
