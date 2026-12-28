use spacetimedb::{ReducerContext, ViewContext, Table, reducer, view};
use rand::RngCore;

mod user;
mod user_identity;
mod user_edit_event;
mod game;
mod game_access;
mod game_invite;
mod my_game;
mod team;
mod my_conversation;
mod my_passage;
mod helpers;
mod conversation;
mod passage;
mod passage_option;
mod passage_text;
mod passage_cursor;
mod open_tab;

use crate::game::{GameReadable, GameWriteable};
use crate::game_access::{GameAccessReadable, GameAccessType, GameAccessWriteable};
use crate::game_invite::{
    GameInvite, GameInviteReadable, GameInviteStatus, GameInviteWriteable, MyGameInvite,
    MyGameMember,
};
use crate::my_game::{MyGame, MyGameReadable};
use crate::team::{MyTeam, TeamReadable, TeamRole, TeamWriteable};
use crate::user::{UserReadable, UserWriteable};
use crate::user_identity::{UserIdentityWriteable};
use crate::helpers::{OrErr};
use crate::conversation::{Conversation, conversation as ConversationTable};
use crate::passage::{Passage, passage as PassageTable};
use crate::passage_option::{PassageOption, passage_option as PassageOptionTable, ConditionGroup, ConditionLogic, ConditionComparison, CompareOperator, StatePrimitive, StateMutation, MutationOperation, SignalTrigger, SignalPayload, SignalField};
use crate::user_edit_event::UserEditEvent;

const AUTH_ISSUER_URL: &str = env!("AUTH_ISSUER_URL");

fn compare(id: &str, key: &str, operator: CompareOperator, value: StatePrimitive) -> ConditionComparison {
    ConditionComparison { id: id.into(), key: key.into(), operator, value }
}
fn mutation(id: &str, key: &str, operation: MutationOperation, value: Option<StatePrimitive>) -> StateMutation {
    StateMutation { id: id.into(), key: key.into(), operation, value }
}
fn signal(id: &str, name: &str, fields: Vec<SignalField>) -> SignalTrigger {
    SignalTrigger { id: id.into(), name: name.into(), payload: SignalPayload { fields } }
}
fn signal_field(key: &str, value: StatePrimitive) -> SignalField { SignalField { key: key.into(), value } }
fn group(id: &str, logic: ConditionLogic, rules: Vec<ConditionComparison>) -> Option<ConditionGroup> {
    Some(ConditionGroup { id: id.into(), logic, rules })
}

#[reducer(init)]
pub fn init(ctx: &ReducerContext) {
    let event = UserEditEvent { by: 1, at: ctx.timestamp };
    let conversation = ctx.db.conversation().insert(Conversation {
        conversation_id: 0,
        game_id: 1,
        name: "North Quay Signal House".to_string(),
        entry_point: Some(1),
        created: event.clone(),
        updated: None,
        deleted: None,
    });
    let passages = [
        ("The Signal Dish", "spk_mara", "She steadies a dented tea tin against the rail and watches the bay lights blur across the tarp. \"You're standing where the old receiver used to be, Analyst. Doesn't bother you?\"", Some("OBSERVATION [Passive · Easy]"), 60.0, 310.0),
        ("Ivo’s Raised Brow", "spk_ivo", "Ivo nudges his cracked headset into place. \"I am not your supervisor, Analyst. Still—if you're borrowing my tea, ask a useful question before it goes cold.\"", Some("TEAMWORK [Easy]"), 640.0, -120.0),
        ("Static Between the Chimneys", "spk_echo", "The tarred service deck remembers heavier footsteps than hers. A low brass note vibrates inside your ribcage: someone else watched the harbor from behind that relay mast, long after the music stopped.", Some("PATTERN SENSE [Medium · Success]"), 640.0, 460.0),
        ("The Relay Room", "spk_mara", "\"I was downstairs, then I wasn't. You know how nights get in this building—everyone hears the radio, nobody remembers the song.\" Her eyes flicker toward the brick housing of the relay mast.", None, 640.0, 1080.0),
        ("A Second Signal", "spk_sera", "Rain beads along your collar as the whole service deck snaps into sharp geometry. Two lines of sight. One missing bolt on the service latch. You turn to Ivo—he's already writing.", None, 1220.0, 340.0),
        ("End · Signal Traced", "spk_ivo", "Ivo snaps his blue notebook shut. \"Good eye, Analyst. Let's bring the flashlight—and maybe leave the tea behind this time.\"", None, 1800.0, 340.0),
        ("End · Rain Keeps Falling", "spk_mara", "She nods once, already turning back toward the dark parapet. The conversation dissolves into the hiss of wet slate and distant dock horns.", None, 1220.0, 1060.0),
    ];
    for (title, voice_id, text, skill_check, position_x, position_y) in passages {
        ctx.db.passage().insert(Passage {
            passage_id: 0, conversation_id: conversation.conversation_id,
            title: title.to_string(), voice_id: voice_id.to_string(), text: text.to_string(), skill_check: skill_check.map(str::to_string),
            position_x, position_y, created: event.clone(), updated: None, deleted: None,
        });
    }
    let options = vec![
        (1, "\"Pour me a cup. It helps me think.\"", 2, None, vec![mutation("m_cig", "offered_tea", MutationOperation::Set, Some(StatePrimitive::Boolean(true))), mutation("m_trust_down", "ivo_trust", MutationOperation::Increment, Some(StatePrimitive::Number(-1.0)))], vec![signal("s_cig", "camera.focus_voice", vec![signal_field("target", StatePrimitive::Text("ivo_rell".into())), signal_field("duration", StatePrimitive::Number(0.5))])], Some("FORCE")),
        (1, "[Quietly] Listen to the relay dish humming in the wind.", 3, None, vec![mutation("m_hum", "heard_humming", MutationOperation::Set, Some(StatePrimitive::Boolean(true)))], vec![signal("s_hum", "audio.play_sting", vec![signal_field("cue", StatePrimitive::Text("inland_shiver".into())), signal_field("gain_db", StatePrimitive::Number(-2.0))])], Some("INSTINCT")),
        (1, "\"We're not here to reminisce. Where were you at midnight?\"", 4, None, vec![mutation("m_mood", "mara_mood", MutationOperation::Set, Some(StatePrimitive::Text("defensive".into()))), mutation("m_lead_1", "signal_clues", MutationOperation::Increment, Some(StatePrimitive::Number(1.0)))], vec![signal("s_rain", "fx.rain_intensity", vec![signal_field("level", StatePrimitive::Number(0.9))])], Some("REASON")),
        (2, "\"Fair point, Ivo. Watch the stairwell while I press her.\"", 4, None, vec![mutation("m_trust_up", "ivo_trust", MutationOperation::Increment, Some(StatePrimitive::Number(2.0)))], vec![signal("s_ivo_nod", "animation.play", vec![signal_field("actor", StatePrimitive::Text("ivo_rell".into())), signal_field("clip", StatePrimitive::Text("nod_notebook".into()))])], None),
        (2, "Let the steam drift toward the sea and stare at the rusted skylight.", 3, group("grp_cig", ConditionLogic::And, vec![compare("cmp_tea_taken", "offered_tea", CompareOperator::Eq, StatePrimitive::Boolean(true))]), vec![], vec![], None),
        (3, "\"Wait. Did someone else have a key to the relay mast?\"", 5, group("grp_tank_unlock", ConditionLogic::Or, vec![compare("cmp_heard", "heard_humming", CompareOperator::Eq, StatePrimitive::Boolean(true)), compare("cmp_trust_low", "ivo_trust", CompareOperator::Gte, StatePrimitive::Number(1.0))]), vec![mutation("m_lead_2", "signal_clues", MutationOperation::Increment, Some(StatePrimitive::Number(2.0))), mutation("m_mood_shaken", "mara_mood", MutationOperation::Set, Some(StatePrimitive::Text("shaken".into())))], vec![signal("s_flash", "ui.skill_flash", vec![signal_field("skill", StatePrimitive::Text("pattern_sense".into())), signal_field("result", StatePrimitive::Text("pass".into()))]), signal("s_quest", "quest.advance", vec![signal_field("id", StatePrimitive::Text("signal_house_testimony".into())), signal_field("stage", StatePrimitive::Number(2.0))])], Some("SIGNAL SENSE")),
        (3, "Shake it off. Stick to the timeline.", 4, None, vec![], vec![], None),
        (4, "\"You just looked at the relay mast.\"", 5, group("grp_catch", ConditionLogic::And, vec![compare("cmp_leads", "signal_clues", CompareOperator::Gte, StatePrimitive::Number(1.0)), compare("cmp_not_closed", "mara_mood", CompareOperator::Neq, StatePrimitive::Text("closed".into()))]), vec![mutation("m_lead_3", "signal_clues", MutationOperation::Increment, Some(StatePrimitive::Number(1.0)))], vec![signal("s_sting_drama", "audio.play_sting", vec![signal_field("cue", StatePrimitive::Text("caught_lie".into())), signal_field("gain_db", StatePrimitive::Number(-1.0))])], Some("READ THE ROOM")),
        (4, "\"That's enough for tonight. Keep the door locked.\"", 7, None, vec![mutation("m_mood_closed", "mara_mood", MutationOperation::Set, Some(StatePrimitive::Text("closed".into())))], vec![signal("s_end_cold", "scene.end_conversation", vec![signal_field("outcome", StatePrimitive::Text("withdrew".into())), signal_field("fade", StatePrimitive::Number(0.5))])], None),
        (5, "\"Inspect the latch before the squall washes it clean.\"", 6, None, vec![mutation("m_trust_final", "ivo_trust", MutationOperation::Increment, Some(StatePrimitive::Number(1.0)))], vec![signal("s_quest_unlock", "quest.advance", vec![signal_field("id", StatePrimitive::Text("inspect_relay_mast".into())), signal_field("stage", StatePrimitive::Number(1.0))]), signal("s_scene_done", "scene.end_conversation", vec![signal_field("outcome", StatePrimitive::Text("breakthrough".into())), signal_field("fade", StatePrimitive::Number(0.4))])], None),
    ];
    for (passage_id, text, target_id, condition, mutations, signals, tone_tag) in options {
        ctx.db.passage_option().insert(PassageOption {
            passage_option_id: 0, passage_id, text: text.to_string(), repeatable: false,
            condition, mutations, signals, tone_tag: tone_tag.map(str::to_string),
            target_passage_id: Some(target_id), created: event.clone(), updated: None, deleted: None,
        });
    }
}

#[reducer(client_connected)]
pub fn identity_connected(ctx: &ReducerContext) {
    let jwt_claims = match ctx.sender_auth().jwt() {
        None => return,
        Some(claims) => claims
    };

    let issuer = jwt_claims.issuer();
    let subject = jwt_claims.subject();
    if issuer != AUTH_ISSUER_URL {
        if subject.starts_with("user_") {
            log::warn!("Detected Clerk token {} with unknown issuer {}", subject, issuer);
        }
        return;
    }

    let user = ctx.find_or_insert_user(subject.to_string(), ctx.timestamp);
    ctx.find_or_insert_user_identity(user.user_id, ctx.sender(), ctx.timestamp);
}

#[reducer]
pub fn create_game(ctx: &ReducerContext, name: String) -> Result<(), String> {
    let trimmed = name.trim();
    if trimmed.is_empty() {
        return Err("Game name cannot be empty".to_string());
    }
    ctx.require_authed_user(ctx.sender()).and_then(|user| {
        let game = ctx.create_game(trimmed.to_string(), user.user_id, ctx.timestamp);
        ctx.add_game_ownership(&game, user.user_id, GameAccessType::Write, ctx.timestamp)
            .map(|_| ())
    })
}

#[reducer]
pub fn create_team(ctx: &ReducerContext, name: String) -> Result<(), String> {
    let trimmed = name.trim();
    if trimmed.is_empty() {
        return Err("Team name cannot be empty".to_string());
    }
    ctx.require_authed_user(ctx.sender()).map(|user| {
        let team = ctx.create_team(trimmed.to_string(), user.user_id, ctx.timestamp);
        ctx.add_team_member(team.team_id, user.user_id, TeamRole::Owner, ctx.timestamp);
    })
}

#[reducer]
pub fn create_conversation(ctx: &ReducerContext, game_id: u64, name: String) -> Result<(), String> {
    let trimmed = name.trim();
    if trimmed.is_empty() {
        return Err("Conversation name cannot be empty".to_string());
    }
    let user = ctx.require_authed_user(ctx.sender())?;
    let game = ctx
        .find_game(game_id)
        .or_err(|| format!("Could not find game {}", game_id))?;
    ctx.require_game_write_access(game.game_id, user.user_id)?;

    let event = UserEditEvent { by: user.user_id, at: ctx.timestamp };
    let conversation = ctx.db.conversation().insert(Conversation {
        conversation_id: 0,
        game_id: game.game_id,
        name: trimmed.to_string(),
        entry_point: None,
        created: event.clone(),
        updated: None,
        deleted: None,
    });
    let opening = ctx.db.passage().insert(Passage {
        passage_id: 0,
        conversation_id: conversation.conversation_id,
        title: "Opening".to_string(),
        voice_id: "spk_mara".to_string(),
        text: String::new(),
        skill_check: None,
        position_x: 120.0,
        position_y: 220.0,
        created: event,
        updated: None,
        deleted: None,
    });
    ctx.db.conversation().conversation_id().update(Conversation {
        entry_point: Some(opening.passage_id),
        ..conversation
    });
    Ok(())
}

fn generate_invite_token(ctx: &ReducerContext) -> String {
    let mut bytes = [0u8; 16];
    ctx.rng().fill_bytes(&mut bytes);
    bytes.iter().map(|b| format!("{:02x}", b)).collect()
}

#[reducer]
pub fn create_game_invite(
    ctx: &ReducerContext,
    game_id: u64,
    access_type: GameAccessType,
    recipient_label: Option<String>,
) -> Result<(), String> {
    if access_type == GameAccessType::Revoked {
        return Err("Invite access must be Read or Write".to_string());
    }
    let user = ctx.require_authed_user(ctx.sender())?;
    let game = ctx
        .find_game(game_id)
        .or_err(|| format!("Could not find game {}", game_id))?;
    ctx.require_game_write_access(game.game_id, user.user_id)?;

    let label = recipient_label
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());
    let token = generate_invite_token(ctx);
    ctx.insert_game_invite(
        game.game_id,
        token,
        access_type,
        label,
        user.user_id,
        ctx.timestamp,
    );
    Ok(())
}

#[reducer]
pub fn revoke_game_invite(ctx: &ReducerContext, invite_id: u64) -> Result<(), String> {
    let user = ctx.require_authed_user(ctx.sender())?;
    let invite = ctx
        .find_invite_by_id(invite_id)
        .or_err(|| format!("Could not find invite {}", invite_id))?;
    ctx.require_game_write_access(invite.game_id, user.user_id)?;

    if invite.status != GameInviteStatus::Pending {
        return Err("Only pending invites can be revoked".to_string());
    }
    ctx.update_game_invite(GameInvite {
        status: GameInviteStatus::Revoked,
        revoked: Some(UserEditEvent {
            by: user.user_id,
            at: ctx.timestamp,
        }),
        ..invite
    });
    Ok(())
}

#[reducer]
pub fn accept_game_invite(ctx: &ReducerContext, token: String) -> Result<(), String> {
    let trimmed = token.trim();
    if trimmed.is_empty() {
        return Err("Invite token is required".to_string());
    }
    let user = ctx.require_authed_user(ctx.sender())?;
    let invite = ctx
        .find_invite_by_token(trimmed)
        .or_err(|| "Invite not found or invalid".to_string())?;
    match invite.status {
        GameInviteStatus::Pending => {}
        GameInviteStatus::Accepted => return Err("This invite has already been used".to_string()),
        GameInviteStatus::Revoked => return Err("This invite has been revoked".to_string()),
    }
    let game = ctx
        .find_game(invite.game_id)
        .or_err(|| "The game for this invite no longer exists".to_string())?;

    let existing = ctx.find_game_access(game.game_id, user.user_id);
    let target_access = if game.owner_user_id == user.user_id {
        GameAccessType::Write
    } else if existing
        .as_ref()
        .is_some_and(|ga| ga.access_type == GameAccessType::Write)
    {
        GameAccessType::Write
    } else {
        invite.access_type.clone()
    };

    ctx.upsert_game_access(game.game_id, user.user_id, target_access, ctx.timestamp);
    ctx.update_game_invite(GameInvite {
        status: GameInviteStatus::Accepted,
        accepted_by: Some(user.user_id),
        accepted_at: Some(ctx.timestamp),
        ..invite
    });
    Ok(())
}

#[reducer]
pub fn update_game_member_access(
    ctx: &ReducerContext,
    game_id: u64,
    member_user_id: u64,
    access_type: GameAccessType,
) -> Result<(), String> {
    let user = ctx.require_authed_user(ctx.sender())?;
    let game = ctx
        .find_game(game_id)
        .or_err(|| format!("Could not find game {}", game_id))?;
    if game.owner_user_id != user.user_id {
        return Err("Only the game owner can change member access".to_string());
    }
    if member_user_id == game.owner_user_id {
        return Err("Cannot change the owner's access".to_string());
    }
    ctx.upsert_game_access(game.game_id, member_user_id, access_type, ctx.timestamp);
    Ok(())
}

#[view(accessor = list_my_games, public)]
pub fn list_my_games(ctx: &ViewContext) -> Vec<MyGame> {
    ctx.require_authed_user(ctx.sender())
        .map(|user| ctx.user_owned_games(user.user_id))
        .unwrap_or_default()
}

#[view(accessor = list_my_teams, public)]
pub fn list_my_teams(ctx: &ViewContext) -> Vec<MyTeam> {
    ctx.require_authed_user(ctx.sender())
        .map(|user| ctx.user_teams(user.user_id))
        .unwrap_or_default()
}

#[view(accessor = list_my_game_invites, public)]
pub fn list_my_game_invites(ctx: &ViewContext) -> Vec<MyGameInvite> {
    ctx.require_authed_user(ctx.sender())
        .map(|user| ctx.game_invites_for_user(user.user_id))
        .unwrap_or_default()
}

#[view(accessor = list_my_game_members, public)]
pub fn list_my_game_members(ctx: &ViewContext) -> Vec<MyGameMember> {
    ctx.require_authed_user(ctx.sender())
        .map(|user| ctx.game_members_for_user(user.user_id))
        .unwrap_or_default()
}

// #[view(accessor = get_game, public)]
// pub fn get_game(ctx: &ViewContext, game_id: u64) -> Result<MyGame, String> {
//     ctx.require_authed_user(ctx.sender()).and_then(|user| {
//         ctx.find_game(game_id)
//             .or_err(|| format!("Could not find game {}", game_id))
//             .and_then(|game| {
//                 let access = ctx.require_game_read_access(game.game_id, user.user_id)?;
//                 MyGame::from(&game, &access)
//             })
//     })
// }
