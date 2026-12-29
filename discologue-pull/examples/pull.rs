//! Pulls a Game without Godot, for `./discocli check-live`. Give it the server, the database, a token,
//! the Game's id and the folder. Without the last two it lists the Games.

use std::path::Path;
use std::sync::atomic::AtomicBool;

use discologue_pull::{Server, list_games, pull, write};

fn main() -> Result<(), String> {
    let arguments: Vec<String> = std::env::args().skip(1).collect();
    let server = |uri: &str, database: &str| Server { uri: uri.to_string(), database: database.to_string(), ..Server::live() };
    match arguments.iter().map(String::as_str).collect::<Vec<_>>()[..] {
        [uri, database, token] => println!("{:?}", list_games(&server(uri, database), token, &AtomicBool::new(false))?),
        [uri, database, token, game, folder] => {
            let pulled = pull(&server(uri, database), token, game, &AtomicBool::new(false))?;
            println!("{:?}", write(Path::new(folder), &pulled)?)
        }
        _ => return Err("Which server, database and token?".to_string()),
    }
    Ok(())
}
