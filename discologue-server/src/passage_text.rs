use spacetimedb::{ReducerContext, Table, reducer, table};

#[table(accessor = passage_text_update, public)]
pub struct PassageTextUpdate {
    #[primary_key]
    #[auto_inc]
    pub update_id: u64,

    #[index(btree)]
    pub passage_id: u64,

    pub update: Vec<u8>,
}

#[reducer]
pub fn initialize_passage_text(ctx: &ReducerContext, passage_id: u64, update: Vec<u8>) -> Result<(), String> {
    if ctx.db.passage_text_update().passage_id().filter(passage_id).next().is_some() {
        return Ok(());
    }
    ctx.db.passage_text_update().insert(PassageTextUpdate { update_id: 0, passage_id, update });
    Ok(())
}

#[reducer]
pub fn append_passage_text_update(ctx: &ReducerContext, passage_id: u64, update: Vec<u8>) -> Result<(), String> {
    ctx.db.passage_text_update().insert(PassageTextUpdate { update_id: 0, passage_id, update });
    Ok(())
}
