//! Pulls a Game without Godot, for `./discocli check-live`. Give it the server, the database, a token,
//! the Game's id, the folder, and the id of a Game Release unless it's for Latest. Without a folder it
//! lists the Game Releases, and without a Game the Games.

use std::path::Path;
use std::sync::atomic::AtomicBool;

use discologue_pull::{Server, list_games, list_releases, pull, write};

fn main() -> Result<(), String> {
    let arguments: Vec<String> = std::env::args().skip(1).collect();
    let server = |uri: &str, database: &str| Server { uri: uri.to_string(), database: database.to_string(), ..Server::live() };
    match arguments.iter().map(String::as_str).collect::<Vec<_>>()[..] {
        [uri, database, token] => println!("{:?}", list_games(&server(uri, database), token, &AtomicBool::new(false))?),
        [uri, database, token, game] => {
            let releases = list_releases(&server(uri, database), token, game, &AtomicBool::new(false))?;
            println!("{:?}", releases.into_iter().map(|each| (each.id, each.number, each.name, each.made_by)).collect::<Vec<_>>())
        }
        [uri, database, token, game, folder, ref release @ ..] if release.len() < 2 => {
            let pulled = pull(&server(uri, database), token, game, release.first().copied(), &AtomicBool::new(false))?;
            println!("{:?}", write(Path::new(folder), &pulled)?)
        }
        _ => return Err("Which server, database and token?".to_string()),
    }
    Ok(())
}
