use spacetimedb::{ReducerContext, Table, reducer, table};
use crate::user_edit_event::{UserEditEvent};

#[table(accessor = passage, public)]
pub struct Passage {
    #[primary_key]
    #[auto_inc]
    pub passage_id: u64,

    #[index(btree)]
    pub conversation_id: u64,

    pub title: String,

    pub voice_id: String,

    pub text: String,

    pub skill_check: Option<String>,

    pub position_x: f64,

    pub position_y: f64,

    pub created: UserEditEvent,

    pub updated: Option<UserEditEvent>,

    pub deleted: Option<UserEditEvent>,
}

#[reducer]
pub fn delete_passage(ctx: &ReducerContext, passage_id: u64) -> Result<(), String> {
    let passage = ctx.db.passage().passage_id().find(passage_id)
        .ok_or_else(|| format!("Passage {passage_id} does not exist"))?;
    if passage.deleted.is_some() { return Ok(()); }
    ctx.db.passage().insert(Passage {
        passage_id: passage.passage_id,
        conversation_id: passage.conversation_id,
        title: passage.title,
        voice_id: passage.voice_id,
        text: passage.text,
        skill_check: passage.skill_check,
        position_x: passage.position_x,
        position_y: passage.position_y,
        created: passage.created,
        updated: passage.updated,
        deleted: Some(crate::user_edit_event::UserEditEvent { by: 1, at: ctx.timestamp }),
    });
    Ok(())
}

#[reducer]
pub fn restore_passage(ctx: &ReducerContext, passage_id: u64) -> Result<(), String> {
    let passage = ctx.db.passage().passage_id().find(passage_id)
        .ok_or_else(|| format!("Passage {passage_id} does not exist"))?;
    if passage.deleted.is_none() { return Ok(()); }
    ctx.db.passage().insert(Passage {
        passage_id: passage.passage_id,
        conversation_id: passage.conversation_id,
        title: passage.title,
        voice_id: passage.voice_id,
        text: passage.text,
        skill_check: passage.skill_check,
        position_x: passage.position_x,
        position_y: passage.position_y,
        created: passage.created,
        updated: passage.updated,
        deleted: None,
    });
    Ok(())
}
