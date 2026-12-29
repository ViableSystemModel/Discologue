use std::fs::{self, File, OpenOptions};
use std::io::{BufRead, BufReader, ErrorKind, Write};
use std::net::{Ipv4Addr, TcpListener, TcpStream};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use base64::Engine;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use reqwest::Url;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

use crate::{Accounts, http};

const PATIENCE: Duration = Duration::from_secs(10 * 60);
const SIGN_IN_AGAIN: &str = "You're no longer signed in. Sign in again.";

/// Signing in through the browser, as RFC 8252 describes it for apps: the browser comes back to an
/// address on this computer, where only we listen.
pub struct BrowserSignIn {
    accounts: Accounts,
    listener: TcpListener,
    /// Shows that an answer belongs to this attempt.
    state: String,
    /// Shows that whoever has the answer also asked the question.
    verifier: String,
}

impl BrowserSignIn {
    pub fn begin(accounts: &Accounts) -> Result<Self, String> {
        let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0))
            .and_then(|listener| listener.set_nonblocking(true).map(|()| listener))
            .map_err(|error| format!("Can't wait for the browser: {error}"))?;
        Ok(BrowserSignIn { accounts: accounts.clone(), listener, state: random()?, verifier: random()? })
    }

    /// The page to open in the browser.
    pub fn url(&self) -> String {
        let challenge = URL_SAFE_NO_PAD.encode(Sha256::digest(&self.verifier));
        let mut url = Url::parse(&format!("{}/oauth/authorize", self.accounts.issuer)).expect("the issuer is a URL");
        url.query_pairs_mut()
            .append_pair("response_type", "code")
            .append_pair("client_id", &self.accounts.client_id)
            .append_pair("redirect_uri", &self.redirect_uri())
            .append_pair("scope", "profile offline_access")
            .append_pair("state", &self.state)
            .append_pair("code_challenge", &challenge)
            .append_pair("code_challenge_method", "S256");
        url.into()
    }

    /// Waits for the person, until `cancelled`.
    pub fn finish(self, login: &Login, cancelled: &AtomicBool) -> Result<(), String> {
        let started = Instant::now();
        loop {
            if cancelled.load(Ordering::Relaxed) {
                return Err("Signing in was cancelled.".to_string());
            }
            if started.elapsed() > PATIENCE {
                return Err("Nobody signed in for 10 minutes. Try again.".to_string());
            }
            match self.listener.accept() {
                Ok((stream, _)) => {
                    if let Some(answer) = self.read_answer(stream) {
                        let code = answer?;
                        return login.exchange(&[
                            ("grant_type", "authorization_code"),
                            ("code", &code),
                            ("code_verifier", &self.verifier),
                            ("redirect_uri", &self.redirect_uri()),
                        ]);
                    }
                }
                Err(error) if error.kind() == ErrorKind::WouldBlock => std::thread::sleep(Duration::from_millis(100)),
                Err(error) => return Err(format!("Can't wait for the browser: {error}")),
            }
        }
    }

    fn redirect_uri(&self) -> String {
        let port = self.listener.local_addr().expect("it's listening").port();
        format!("http://127.0.0.1:{port}/callback")
    }

    /// None for anything but the answer to this attempt. Browsers also ask for icons, or connect and
    /// say nothing, and other programs can connect too.
    fn read_answer(&self, mut stream: TcpStream) -> Option<Result<String, String>> {
        stream.set_nonblocking(false).ok()?;
        stream.set_read_timeout(Some(Duration::from_secs(2))).ok()?;
        let mut request = String::new();
        BufReader::new(std::io::Read::take(&stream, 16 * 1024)).read_line(&mut request).ok()?;
        let answer = self.answer_in(&request);
        let (status, text) = match &answer {
            Some(Ok(_)) => ("200 OK", "You're signed in. You can close this page and go back to Godot."),
            Some(Err(_)) => ("200 OK", "You're not signed in. You can close this page and go back to Godot."),
            None => ("404 Not Found", "There's nothing here."),
        };
        // Whether the page shows up doesn't matter to the rest.
        let _ = write!(
            stream,
            "HTTP/1.1 {status}\r\nContent-Type: text/plain; charset=utf-8\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{text}",
            text.len()
        );
        answer
    }

    fn answer_in(&self, request: &str) -> Option<Result<String, String>> {
        let path = request.strip_prefix("GET ")?.split(' ').next()?;
        let url = Url::parse("http://127.0.0.1").ok()?.join(path).ok()?;
        let find = |name: &str| url.query_pairs().find(|(key, _)| key == name).map(|(_, value)| value.into_owned());
        if url.path() != "/callback" || find("state")? != self.state {
            return None;
        }
        // Another service could have sent the browser here.
        if find("iss").is_some_and(|issuer| issuer != self.accounts.issuer) {
            return None;
        }
        Some(match (find("code"), find("error").as_deref()) {
            (Some(code), None) => Ok(code),
            (_, Some("access_denied")) => Err("You didn't allow the plugin to sign in.".to_string()),
            (_, error) => Err(format!("Signing in didn't work: {}.", error.unwrap_or("the answer was empty"))),
        })
    }
}

fn random() -> Result<String, String> {
    let mut bytes = [0; 32];
    getrandom::fill(&mut bytes).map_err(|error| format!("Can't sign in safely: {error}"))?;
    Ok(URL_SAFE_NO_PAD.encode(bytes))
}

/// Who is signed in on this computer. It's a file that only they can read, and every Godot editor
/// they have open uses the same one.
#[derive(Clone, Debug)]
pub struct Login {
    accounts: Accounts,
    file: PathBuf,
}

#[derive(Serialize, Deserialize)]
struct Tokens {
    access: String,
    /// In seconds since 1970.
    access_expires: u64,
    /// Gets a new access token, once. It comes with the next refresh token.
    refresh: String,
}

impl Login {
    pub fn new(accounts: &Accounts, file: PathBuf) -> Self {
        Login { accounts: accounts.clone(), file }
    }

    pub fn is_signed_in(&self) -> bool {
        self.read().is_some()
    }

    /// Something to show the server that it's them.
    pub fn token(&self) -> Result<String, String> {
        // Two editors using the same refresh token would look like a thief, and end the sign-in.
        let _turn = self.take_turn()?;
        let Some(tokens) = self.read() else { return Err(SIGN_IN_AGAIN.to_string()) };
        if now() + 60 < tokens.access_expires {
            return Ok(tokens.access);
        }
        self.renew(&[("grant_type", "refresh_token"), ("refresh_token", &tokens.refresh)])
    }

    /// Also ends it at the account service, if that can be reached.
    pub fn sign_out(&self) -> Result<(), String> {
        let _turn = self.take_turn()?;
        if let Some(tokens) = self.read() {
            let form = [("client_id", self.accounts.client_id.as_str()), ("token", &tokens.refresh)];
            let _ = http()?.post(format!("{}/oauth/token/revoke", self.accounts.issuer)).form(&form).send();
        }
        self.forget()
    }

    fn exchange(&self, form: &[(&str, &str)]) -> Result<(), String> {
        let _turn = self.take_turn()?;
        self.renew(form).map(|_| ())
    }

    fn renew(&self, form: &[(&str, &str)]) -> Result<String, String> {
        #[derive(Deserialize)]
        struct Granted {
            access_token: String,
            expires_in: u64,
            refresh_token: String,
        }
        let mut form = form.to_vec();
        form.push(("client_id", &self.accounts.client_id));
        let unreachable = |error: reqwest::Error| format!("Can't reach the sign-in service: {}", error.without_url());
        let answer = http()?.post(format!("{}/oauth/token", self.accounts.issuer)).form(&form).send().map_err(unreachable)?;
        if answer.status().is_client_error() {
            self.forget()?;
            return Err(SIGN_IN_AGAIN.to_string());
        }
        let granted: Granted = answer.error_for_status().and_then(|answer| answer.json()).map_err(unreachable)?;
        self.save(&Tokens {
            access: granted.access_token.clone(),
            access_expires: now() + granted.expires_in,
            refresh: granted.refresh_token,
        })?;
        Ok(granted.access_token)
    }

    /// Until it's dropped, other editors wait.
    fn take_turn(&self) -> Result<File, String> {
        if let Some(folder) = self.file.parent() {
            fs::create_dir_all(folder).map_err(|error| self.unusable(error))?;
        }
        let lock = OpenOptions::new().create(true).truncate(false).write(true).open(self.file.with_extension("lock"));
        lock.and_then(|lock| lock.lock().map(|()| lock)).map_err(|error| self.unusable(error))
    }

    /// None when nobody is signed in, or the file is of no use.
    fn read(&self) -> Option<Tokens> {
        serde_json::from_str(&fs::read_to_string(&self.file).ok()?).ok()
    }

    fn save(&self, tokens: &Tokens) -> Result<(), String> {
        let text = serde_json::to_string(tokens).expect("this only has what JSON can hold");
        let new = self.file.with_extension("new");
        // One with other permissions could be left from before.
        let _ = fs::remove_file(&new);
        let mut options = OpenOptions::new();
        options.write(true).create_new(true);
        #[cfg(unix)]
        std::os::unix::fs::OpenOptionsExt::mode(&mut options, 0o600);
        options
            .open(&new)
            .and_then(|mut file| file.write_all(text.as_bytes()).and_then(|()| file.sync_all()))
            .and_then(|()| fs::rename(&new, &self.file))
            .map_err(|error| self.unusable(error))
    }

    fn forget(&self) -> Result<(), String> {
        match fs::remove_file(&self.file) {
            Err(error) if error.kind() != ErrorKind::NotFound => Err(self.unusable(error)),
            _ => Ok(()),
        }
    }

    fn unusable(&self, error: std::io::Error) -> String {
        format!("Can't use {}, which keeps you signed in: {error}", self.file.display())
    }
}

fn now() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |time| time.as_secs())
}

#[cfg(test)]
mod tests {
    use std::io::Read;
    use std::sync::{Arc, Mutex};
    use std::thread;

    use super::*;

    /// An account service that keeps what it's asked, and grants whatever it's told to.
    fn service(answers: Vec<(u16, String)>) -> (Accounts, Arc<Mutex<Vec<String>>>) {
        let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).unwrap();
        let issuer = format!("http://{}", listener.local_addr().unwrap());
        let asked = Arc::new(Mutex::new(vec![]));
        let heard = asked.clone();
        thread::spawn(move || {
            for (status, body) in answers {
                let (mut stream, _) = listener.accept().unwrap();
                let mut reader = BufReader::new(stream.try_clone().unwrap());
                let (mut first, mut length) = (String::new(), 0);
                reader.read_line(&mut first).unwrap();
                loop {
                    let mut line = String::new();
                    reader.read_line(&mut line).unwrap();
                    if let Some(value) = line.to_lowercase().strip_prefix("content-length:") {
                        length = value.trim().parse().unwrap();
                    }
                    if line.trim().is_empty() {
                        break;
                    }
                }
                let mut form = vec![0; length];
                reader.read_exact(&mut form).unwrap();
                heard.lock().unwrap().push(format!("{} {}", first.split(' ').nth(1).unwrap(), String::from_utf8(form).unwrap()));
                write!(stream, "HTTP/1.1 {status} X\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}", body.len()).unwrap();
            }
        });
        (Accounts { issuer, client_id: "plugin".to_string() }, asked)
    }

    fn grant(access: &str, refresh: &str, seconds: u64) -> (u16, String) {
        (200, format!(r#"{{"access_token": "{access}", "refresh_token": "{refresh}", "expires_in": {seconds}, "token_type": "bearer"}}"#))
    }

    fn visit(url: &str) -> u16 {
        reqwest::blocking::get(url).unwrap().status().as_u16()
    }

    #[test]
    fn signs_in_through_the_browser_and_stays_signed_in() {
        let folder = tempfile::tempdir().unwrap();
        let (accounts, asked) = service(vec![grant("one", "r1", 0), grant("two", "r2", 3600), (200, "{}".to_string())]);
        let login = Login::new(&accounts, folder.path().join("deep/sign_in.json"));
        assert!(!login.is_signed_in());

        let attempt = BrowserSignIn::begin(&accounts).unwrap();
        let asks = Url::parse(&attempt.url()).unwrap();
        let ask = |name: &str| asks.query_pairs().find(|(key, _)| key == name).unwrap().1.into_owned();
        let (back, state, verifier) = (ask("redirect_uri"), ask("state"), attempt.verifier.clone());
        assert_eq!(ask("code_challenge"), URL_SAFE_NO_PAD.encode(Sha256::digest(&verifier)));

        let waiting = thread::spawn({
            let login = login.clone();
            move || attempt.finish(&login, &AtomicBool::new(false))
        });
        // None of these are the answer, and it keeps waiting.
        let silent = TcpStream::connect(back.trim_start_matches("http://").trim_end_matches("/callback")).unwrap();
        assert_eq!(visit(&format!("{back}?code=stolen&state=guess")), 404);
        assert_eq!(visit(&format!("{back}?code=other&state={state}&iss=https://elsewhere.invalid")), 404);
        assert_eq!(visit(&back.replace("callback", "favicon.ico")), 404);
        assert_eq!(visit(&format!("{back}?code=c0de&state={state}&iss={}", accounts.issuer)), 200);
        waiting.join().unwrap().unwrap();
        drop(silent);

        assert!(login.is_signed_in());
        assert_eq!(login.token().as_deref(), Ok("two"), "the first one had already expired");
        assert_eq!(login.token().as_deref(), Ok("two"), "this one hasn't");
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(fs::metadata(&login.file).unwrap().permissions().mode() & 0o777, 0o600);
        }
        login.sign_out().unwrap();
        assert!(!login.is_signed_in());

        let asked = asked.lock().unwrap();
        assert!(asked[0].starts_with("/oauth/token grant_type=authorization_code&code=c0de"), "{}", asked[0]);
        assert!(asked[0].contains(&format!("code_verifier={verifier}")) && asked[0].ends_with("client_id=plugin"));
        assert_eq!(asked[1], "/oauth/token grant_type=refresh_token&refresh_token=r1&client_id=plugin");
        assert_eq!(asked[2], "/oauth/token/revoke client_id=plugin&token=r2");
    }

    #[test]
    fn says_why_it_did_not_work() {
        let folder = tempfile::tempdir().unwrap();
        let (accounts, _) = service(vec![grant("one", "r1", 0), (503, String::new()), (400, "{}".to_string())]);
        let login = Login::new(&accounts, folder.path().join("sign_in.json"));
        assert_eq!(login.token(), Err(SIGN_IN_AGAIN.to_string()), "never signed in");

        let attempt = BrowserSignIn::begin(&accounts).unwrap();
        let answer = attempt.answer_in(&format!("GET /callback?error=access_denied&state={} HTTP/1.1\r\n", attempt.state));
        assert_eq!(answer, Some(Err("You didn't allow the plugin to sign in.".to_string())));
        assert!(attempt.finish(&login, &AtomicBool::new(true)).unwrap_err().contains("cancelled"));

        login.exchange(&[("grant_type", "authorization_code")]).unwrap();
        assert!(login.token().unwrap_err().starts_with("Can't reach the sign-in service"));
        assert!(login.is_signed_in(), "it may work again later");
        assert_eq!(login.token(), Err(SIGN_IN_AGAIN.to_string()), "it was ended elsewhere");
        assert!(!login.is_signed_in());
    }
}
