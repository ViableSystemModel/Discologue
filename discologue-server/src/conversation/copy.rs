//! Unchanging copies of Conversations, which releases are made of. A Conversation that nobody has
//! changed since keeps its copy, so many releases can have the same one.
//!
//! Only what isn't deleted is copied, and texts as what they were at that moment. Nothing here asks
//! who wants to know: that's up to `crate::release`.

use std::collections::HashMap;

use spacetimedb::{CtxDbRead, ReducerContext, SpacetimeType, Table, Timestamp, table};

use super::access::game_of;
use super::alternate::{PassageAlternate, passage_alternate__view};
use super::check::{Check, FailureTarget, check__view};
use super::passage::{Passage, passage__view};
use super::passage_option::{Condition, PassageOption, Signal, StateMutation, passage_option__view};
use super::scene::{Conversation, Opening, conversation__view};
use super::text::passage_text_update__view;
use crate::state_variable::{StateValue, StateVariable, StateVariableType, state_variables_of_conversation};
use crate::user_edit_event::UserEditEvent;

#[derive(Clone, Debug, PartialEq)]
#[table(accessor = conversation_copy)]
pub struct ConversationCopy {
    /// 0 until it's stored, as in everything below.
    #[primary_key]
    #[auto_inc]
    pub conversation_copy_id: u64,

    #[index(btree)]
    pub conversation_id: u64,

    /// The one that owned it.
    pub team_id: u64,

    pub name: String,

    /// What it was then. Games go by the current one.
    pub identifier: String,

    pub entry_point: u64,

    /// The last time that anything in the Conversation was changed, deleted things and texts
    /// included.
    pub changed_at: Timestamp,

    /// Empty when there are none.
    #[default(None::<Vec<Opening>>)]
    pub openings: Option<Vec<Opening>>,
}

#[derive(SpacetimeType, Clone, Debug, PartialEq)]
pub struct AlternateCopy {
    pub passage_alternate_id: u64,
    pub condition: Option<Condition>,
    pub text: String,
    pub damaged: bool,
}

#[derive(Clone, Debug, PartialEq)]
#[table(accessor = passage_copy)]
pub struct PassageCopy {
    #[primary_key]
    #[auto_inc]
    pub passage_copy_id: u64,

    #[index(btree)]
    pub conversation_copy_id: u64,

    pub passage_id: u64,

    pub title: String,

    pub voice_id: Option<u64>,

    pub position_x: f64,

    pub position_y: f64,

    pub created_at: Timestamp,

    pub text: String,

    /// Part of the text couldn't be read, and is missing from it.
    pub damaged: bool,

    /// In order. Empty when there are none.
    #[default(None::<Vec<AlternateCopy>>)]
    pub alternates: Option<Vec<AlternateCopy>>,

    #[default(None::<u64>)]
    pub target_passage_id: Option<u64>,
}

#[derive(Clone, Debug, PartialEq)]
#[table(accessor = passage_option_copy)]
pub struct PassageOptionCopy {
    #[primary_key]
    #[auto_inc]
    pub passage_option_copy_id: u64,

    #[index(btree)]
    pub conversation_copy_id: u64,

    pub passage_option_id: u64,

    pub passage_id: u64,

    pub place: f64,

    pub text: String,

    pub damaged: bool,

    pub condition: Option<Condition>,

    pub mutations: Vec<StateMutation>,

    pub signals: Vec<Signal>,

    pub tone_tag: Option<String>,

    pub target_passage_id: Option<u64>,

    pub hide_when_unmet: bool,
}

#[derive(Clone, Debug, PartialEq)]
#[table(accessor = check_copy)]
pub struct CheckCopy {
    #[primary_key]
    #[auto_inc]
    pub check_copy_id: u64,

    #[index(btree)]
    pub conversation_copy_id: u64,

    pub check_id: u64,

    pub passage_id: u64,

    pub passage_option_id: Option<u64>,

    pub name: String,

    pub voice_id: Option<u64>,

    pub passive: bool,

    pub once_only: bool,

    pub difficulty: f64,

    pub success_mutations: Vec<StateMutation>,

    pub success_signals: Vec<Signal>,

    pub failure_mutations: Vec<StateMutation>,

    pub failure_signals: Vec<Signal>,

    pub failure_target: FailureTarget,

    #[default(None::<u64>)]
    pub success_target: Option<u64>,
}

/// Only those that belong to the Conversation itself.
#[derive(Clone, Debug, PartialEq)]
#[table(accessor = state_variable_copy)]
pub struct StateVariableCopy {
    #[primary_key]
    #[auto_inc]
    pub state_variable_copy_id: u64,

    #[index(btree)]
    pub conversation_copy_id: u64,

    pub state_variable_id: u64,

    pub name: String,

    pub value_type: StateVariableType,

    pub enum_values: Vec<String>,

    pub default_value: StateValue,

    pub auto_reset: bool,

    pub description: Option<String>,
}

/// Everything in a Conversation at one moment, each kind in an order that stays the same.
#[derive(SpacetimeType, Clone, Debug, PartialEq)]
pub struct ConversationContent {
    pub conversation: ConversationCopy,
    pub passages: Vec<PassageCopy>,
    pub options: Vec<PassageOptionCopy>,
    pub checks: Vec<CheckCopy>,
    pub state_variables: Vec<StateVariableCopy>,
}

impl ConversationContent {
    /// Whether a copy of one would be the same as the other's. It isn't about when they changed.
    pub fn is_same(&self, other: &Self) -> bool {
        self.comparable() == other.comparable()
    }

    /// Whether a player would get the same from both. Where Passages are on the canvas doesn't matter.
    pub fn plays_the_same(&self, other: &Self) -> bool {
        let unplaced = |content: &Self| {
            let mut content = content.comparable();
            for passage in &mut content.passages {
                (passage.position_x, passage.position_y) = (0.0, 0.0);
            }
            content
        };
        unplaced(self) == unplaced(other)
    }

    fn comparable(&self) -> Self {
        let mut content = self.clone();
        content.set_copy_id(0);
        content.conversation.changed_at = Timestamp::UNIX_EPOCH;
        content.passages.iter_mut().for_each(|copy| copy.passage_copy_id = 0);
        content.options.iter_mut().for_each(|copy| copy.passage_option_copy_id = 0);
        content.checks.iter_mut().for_each(|copy| copy.check_copy_id = 0);
        content.state_variables.iter_mut().for_each(|copy| copy.state_variable_copy_id = 0);
        content
    }

    fn set_copy_id(&mut self, id: u64) {
        self.conversation.conversation_copy_id = id;
        self.passages.iter_mut().for_each(|copy| copy.conversation_copy_id = id);
        self.options.iter_mut().for_each(|copy| copy.conversation_copy_id = id);
        self.checks.iter_mut().for_each(|copy| copy.conversation_copy_id = id);
        self.state_variables.iter_mut().for_each(|copy| copy.conversation_copy_id = id);
    }
}

/// Those a Team owns, in an order that stays the same.
pub fn conversations_of_team(db: &impl CtxDbRead, team_id: u64) -> Vec<Conversation> {
    let owned = db.db_read_only().conversation().team_id().filter(team_id);
    let mut owned: Vec<_> = owned.filter(|conversation| conversation.deleted.is_none()).collect();
    owned.sort_by_key(|conversation| conversation.conversation_id);
    owned
}

/// What a copy of a Conversation would be right now.
pub fn read_content(db: &impl CtxDbRead, conversation: Conversation) -> ConversationContent {
    let tables = db.db_read_only();
    let conversation_id = conversation.conversation_id;
    let mut changed_at = [&conversation.updated, &conversation.deleted]
        .into_iter()
        .flatten()
        .fold(conversation.created.at, |latest, edit| latest.max(edit.at));
    let mut saw = |created: &UserEditEvent, updated: &Option<UserEditEvent>, deleted: &Option<UserEditEvent>| {
        for edit in [Some(created), updated.as_ref(), deleted.as_ref()].into_iter().flatten() {
            changed_at = changed_at.max(edit.at);
        }
        deleted.is_none()
    };

    let (mut passages, mut options, mut checks) = (vec![], vec![], vec![]);
    for passage in tables.passage().conversation_id().filter(conversation_id) {
        // By what it's the text of: a Response Option, an Alternate, or the Passage itself.
        let mut updates: HashMap<(Option<u64>, Option<u64>), Vec<(u64, Vec<u8>)>> = HashMap::new();
        for row in tables.passage_text_update().passage_id().filter(passage.passage_id) {
            saw(&row.created, &None, &None);
            updates.entry((row.passage_option_id, row.passage_alternate_id)).or_default().push((row.update_id, row.update));
        }
        let mut text = |of| discologue_text::merge(updates.remove(&of).unwrap_or_default());
        // Asks about everything in a deleted Passage too, for when that was changed.
        let is_kept = saw(&passage.created, &passage.updated, &passage.deleted);
        for option in tables.passage_option().passage_id().filter(passage.passage_id) {
            if saw(&option.created, &option.updated, &option.deleted) && is_kept {
                let text = text((Some(option.passage_option_id), None));
                options.push(copy_option(option, text));
            }
        }
        let mut alternates = vec![];
        for alternate in tables.passage_alternate().passage_id().filter(passage.passage_id) {
            if saw(&alternate.created, &alternate.updated, &alternate.deleted) && is_kept {
                alternates.push(alternate);
            }
        }
        for check in tables.check().passage_id().filter(passage.passage_id) {
            if saw(&check.created, &check.updated, &check.deleted) && is_kept {
                checks.push(copy_check(check));
            }
        }
        if is_kept {
            alternates.sort_by(|one, other| {
                one.place.total_cmp(&other.place).then(one.passage_alternate_id.cmp(&other.passage_alternate_id))
            });
            let alternates = alternates.into_iter().map(|alternate| {
                let text = text((None, Some(alternate.passage_alternate_id)));
                copy_alternate(alternate, text)
            });
            let alternates = alternates.collect();
            passages.push(copy_passage(passage, text((None, None)), alternates));
        }
    }
    // A Check stays when only its Response Option is deleted.
    checks.retain(|check| match check.passage_option_id {
        Some(id) => options.iter().any(|option| option.passage_option_id == id),
        None => true,
    });

    let mut state_variables = vec![];
    if let Some(game_id) = game_of(db, &conversation) {
        for variable in state_variables_of_conversation(db, game_id, conversation_id) {
            if saw(&variable.created, &variable.updated, &variable.deleted) {
                state_variables.push(copy_state_variable(variable));
            }
        }
    }

    passages.sort_by_key(|passage| (passage.created_at, passage.passage_id));
    options.sort_by(|one, other| {
        let of_passage = one.passage_id.cmp(&other.passage_id);
        of_passage.then(one.place.total_cmp(&other.place)).then(one.passage_option_id.cmp(&other.passage_option_id))
    });
    checks.sort_by_key(|check| check.check_id);
    state_variables.sort_by_key(|variable| variable.state_variable_id);
    ConversationContent {
        conversation: ConversationCopy {
            conversation_copy_id: 0,
            conversation_id,
            team_id: conversation.team_id,
            name: conversation.name,
            identifier: conversation.identifier,
            entry_point: conversation.entry_point,
            changed_at,
            openings: conversation.openings,
        },
        passages,
        options,
        checks,
        state_variables,
    }
}

/// A copy that was kept, with everything in it.
pub fn copy_of(db: &impl CtxDbRead, conversation_copy_id: u64) -> Option<ConversationContent> {
    let tables = db.db_read_only();
    let conversation = find_copy(db, conversation_copy_id)?;
    let mut passages: Vec<_> = tables.passage_copy().conversation_copy_id().filter(conversation_copy_id).collect();
    let mut options: Vec<_> = tables.passage_option_copy().conversation_copy_id().filter(conversation_copy_id).collect();
    let mut checks: Vec<_> = tables.check_copy().conversation_copy_id().filter(conversation_copy_id).collect();
    let mut state_variables: Vec<_> =
        tables.state_variable_copy().conversation_copy_id().filter(conversation_copy_id).collect();
    // They were stored in order.
    passages.sort_by_key(|copy| copy.passage_copy_id);
    options.sort_by_key(|copy| copy.passage_option_copy_id);
    checks.sort_by_key(|copy| copy.check_copy_id);
    state_variables.sort_by_key(|copy| copy.state_variable_copy_id);
    Some(ConversationContent { conversation, passages, options, checks, state_variables })
}

/// Only the copy's own row.
pub fn find_copy(db: &impl CtxDbRead, conversation_copy_id: u64) -> Option<ConversationCopy> {
    db.db_read_only().conversation_copy().conversation_copy_id().find(conversation_copy_id)
}

/// Stores a copy, unless the last one of that Conversation is the same, and says which it is.
pub fn keep_copy(ctx: &ReducerContext, mut content: ConversationContent) -> u64 {
    let copies = ctx.db.conversation_copy().conversation_id().filter(content.conversation.conversation_id);
    let last = copies.map(|copy| copy.conversation_copy_id).max().and_then(|id| copy_of(ctx, id));
    if let Some(last) = last.filter(|last| last.is_same(&content)) {
        return last.conversation.conversation_copy_id;
    }
    let id = ctx.db.conversation_copy().insert(content.conversation.clone()).conversation_copy_id;
    content.set_copy_id(id);
    content.passages.into_iter().for_each(|copy| _ = ctx.db.passage_copy().insert(copy));
    content.options.into_iter().for_each(|copy| _ = ctx.db.passage_option_copy().insert(copy));
    content.checks.into_iter().for_each(|copy| _ = ctx.db.check_copy().insert(copy));
    content.state_variables.into_iter().for_each(|copy| _ = ctx.db.state_variable_copy().insert(copy));
    id
}

fn copy_passage(passage: Passage, text: discologue_text::Merged, alternates: Vec<AlternateCopy>) -> PassageCopy {
    PassageCopy {
        passage_copy_id: 0,
        conversation_copy_id: 0,
        passage_id: passage.passage_id,
        title: passage.title,
        voice_id: passage.voice_id,
        position_x: passage.position_x,
        position_y: passage.position_y,
        created_at: passage.created.at,
        text: text.text,
        damaged: text.damaged,
        alternates: (!alternates.is_empty()).then_some(alternates),
        target_passage_id: passage.target_passage_id,
    }
}

fn copy_alternate(alternate: PassageAlternate, text: discologue_text::Merged) -> AlternateCopy {
    AlternateCopy {
        passage_alternate_id: alternate.passage_alternate_id,
        condition: alternate.condition,
        text: text.text,
        damaged: text.damaged,
    }
}

fn copy_option(option: PassageOption, text: discologue_text::Merged) -> PassageOptionCopy {
    PassageOptionCopy {
        passage_option_copy_id: 0,
        conversation_copy_id: 0,
        passage_option_id: option.passage_option_id,
        passage_id: option.passage_id,
        place: option.place,
        text: text.text,
        damaged: text.damaged,
        condition: option.condition,
        mutations: option.mutations,
        signals: option.signals,
        tone_tag: option.tone_tag,
        target_passage_id: option.target_passage_id,
        hide_when_unmet: option.hide_when_unmet,
    }
}

fn copy_check(check: Check) -> CheckCopy {
    CheckCopy {
        check_copy_id: 0,
        conversation_copy_id: 0,
        check_id: check.check_id,
        passage_id: check.passage_id,
        passage_option_id: check.passage_option_id,
        name: check.name,
        voice_id: check.voice_id,
        passive: check.passive,
        once_only: check.once_only,
        difficulty: check.difficulty,
        success_mutations: check.success_mutations,
        success_signals: check.success_signals,
        failure_mutations: check.failure_mutations,
        failure_signals: check.failure_signals,
        failure_target: check.failure_target,
        success_target: check.success_target,
    }
}

fn copy_state_variable(variable: StateVariable) -> StateVariableCopy {
    StateVariableCopy {
        state_variable_copy_id: 0,
        conversation_copy_id: 0,
        state_variable_id: variable.state_variable_id,
        name: variable.name,
        value_type: variable.value_type,
        enum_values: variable.enum_values,
        default_value: variable.default_value,
        auto_reset: variable.auto_reset,
        description: variable.description,
    }
}
