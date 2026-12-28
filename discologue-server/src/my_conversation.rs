use spacetimedb::{SpacetimeType};
use crate::conversation::Conversation;
use crate::my_passage::MyPassage;

#[derive(SpacetimeType)]
pub struct MyConversation {
    pub conversation_id: u64,
    pub game_id: u64,
    pub name: String,
    pub entry_point: Option<u64>,
    pub passages: Vec<MyPassage>,
}

impl MyConversation {
  pub fn from(conversation: Conversation) -> MyConversation {
    MyConversation {
      conversation_id: conversation.conversation_id,
      game_id: conversation.game_id,
      name: conversation.name,
      entry_point: conversation.entry_point,
      passages: vec![],
    }
  }
}