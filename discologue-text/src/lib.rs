//! Puts a text together from the Yjs updates that Discologue stores it as. The server does it for
//! releases, and the Godot plugin when it Pulls what isn't released, so both get the same.

use yrs::updates::decoder::Decode;
use yrs::{Doc, GetString, IdSet, ReadTxn, StateVector, Transact, Update};

#[derive(Clone, Debug, Default, PartialEq)]
pub struct Merged {
    /// Without what can't be read.
    pub text: String,
    /// Whether part of it can't be read and nobody has edited it since, which is when the editor
    /// says so too.
    pub damaged: bool,
}

/// Each update comes with its id, as the server doesn't promise an order.
pub fn merge(mut updates: Vec<(u64, Vec<u8>)>) -> Merged {
    updates.sort_by_key(|(id, _)| *id);
    let doc = Doc::new();
    let text = doc.get_or_insert_text("text");
    let mut edits = doc.transact_mut();
    let mut damaged = false;
    for (_, update) in updates {
        damaged = !Update::decode_v1(&update).is_ok_and(|update| {
            let touched = [update.insertions(true), update.delete_set().clone()];
            edits.apply_update(update).is_ok() && touched.iter().all(|ids| is_here(ids, &edits.state_vector()))
        });
    }
    Merged { text: text.get_string(&edits), damaged }
}

/// Whether nothing that these build on is missing.
fn is_here(ids: &IdSet, state: &StateVector) -> bool {
    ids.iter().all(|(client, ranges)| ranges.iter().all(|range| range.end <= state.get(client)))
}

#[cfg(test)]
mod tests {
    use yrs::Text;

    use super::*;

    /// What each of these edits added to a text, by one writer.
    fn typed(client: u64, start: &Doc, parts: &[&str]) -> Vec<Vec<u8>> {
        let doc = Doc::with_client_id(client);
        let text = doc.get_or_insert_text("text");
        let known = start.transact().encode_state_as_update_v1(&StateVector::default());
        doc.transact_mut().apply_update(Update::decode_v1(&known).unwrap()).unwrap();
        let add = |part: &&str| {
            let mut edits = doc.transact_mut();
            let end = text.len(&edits);
            text.insert(&mut edits, end, part);
            edits.encode_update_v1()
        };
        parts.iter().map(add).collect()
    }

    /// They arrive in the wrong order.
    fn read(updates: &[&Vec<u8>]) -> Merged {
        merge(updates.iter().enumerate().rev().map(|(at, update)| (at as u64, update.to_vec())).collect())
    }

    fn whole(text: &str) -> Merged {
        Merged { text: text.to_string(), damaged: false }
    }

    fn damaged(text: &str) -> Merged {
        Merged { text: text.to_string(), damaged: true }
    }

    #[test]
    fn a_text_is_damaged_until_someone_edits_it() {
        let [one, two, three] = &typed(1, &Doc::new(), &["Fog", " and", " rain"])[..] else { panic!() };
        assert_eq!(read(&[]), whole(""));
        assert_eq!(read(&[one, two, three]), whole("Fog and rain"));

        let garbage = vec![9, 9, 9];
        for damage in [&garbage, &vec![]] {
            assert_eq!(read(&[one, damage]), damaged("Fog"));
            assert_eq!(read(&[one, damage, two]), whole("Fog and"));
        }
        // What the same writer went on with needs the part that's missing.
        assert!(read(&[one, &garbage, three]).damaged);
        assert!(read(&[one, three]).damaged);

        let left = Doc::new();
        left.transact_mut().apply_update(Update::decode_v1(one).unwrap()).unwrap();
        let [repair] = &typed(2, &left, &[" rolls in"])[..] else { panic!() };
        assert_eq!(read(&[one, &garbage, three, repair]), whole("Fog rolls in"));
    }
}
