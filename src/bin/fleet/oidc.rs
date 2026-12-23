use super::{Api, DENIED, Fleet, digest, secret};
use axum::{
    extract::{Query, Request, State},
    http::{HeaderMap, StatusCode as Status, header},
    middleware::Next,
    response::{IntoResponse, Redirect, Response},
};
use openidconnect::{
    AuthorizationCode, ClientId, ClientSecret, CsrfToken, EndpointMaybeSet, EndpointNotSet,
    EndpointSet, IssuerUrl, Nonce, PkceCodeChallenge, PkceCodeVerifier, RedirectUrl, TokenResponse,
    core::{CoreAuthenticationFlow, CoreClient, CoreJwsSigningAlgorithm, CoreProviderMetadata},
};
use reqwest::Url;
use serde::Deserialize;
use std::{
    collections::HashMap,
    env,
    net::IpAddr,
    sync::Mutex,
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};
use subtle::ConstantTimeEq;

type Client = CoreClient<
    EndpointSet,
    EndpointNotSet,
    EndpointNotSet,
    EndpointNotSet,
    EndpointMaybeSet,
    EndpointMaybeSet,
>;
const UNAVAILABLE: Status = Status::SERVICE_UNAVAILABLE;
const FLOW_TTL: u64 = 300;
const MAX_SESSIONS: usize = 1024;

struct Flow {
    state: CsrfToken,
    nonce: Nonce,
    verifier: PkceCodeVerifier,
}

// Only random opaque handles go to the browser. A restart invalidates all handles.
struct Store<T>(Mutex<HashMap<[u8; 32], (Instant, T)>>);
impl<T> Store<T> {
    fn new() -> Self {
        Self(Mutex::new(HashMap::new()))
    }
    fn insert(&self, value: T, seconds: u64) -> Api<String> {
        let handle = secret()?;
        let mut entries = self.0.lock().map_err(|_| UNAVAILABLE)?;
        let now = Instant::now();
        entries.retain(|_, (end, _)| *end > now);
        if entries.len() >= MAX_SESSIONS {
            return Err(Status::TOO_MANY_REQUESTS);
        }
        entries.insert(digest(&handle), (now + Duration::from_secs(seconds), value));
        Ok(handle)
    }
    fn remove(&self, key: [u8; 32]) -> Api<T> {
        self.0
            .lock()
            .map_err(|_| UNAVAILABLE)?
            .remove(&key)
            .filter(|(end, _)| *end > Instant::now())
            .map(|(_, value)| value)
            .ok_or(DENIED)
    }
}

#[derive(Clone)]
pub(super) struct User {
    pub subject: String,
    /// For display only. Providers let users change it, so never use it for access.
    pub name: Option<String>,
    pub admin: bool,
}

#[derive(Debug, Clone, serde::Serialize, Deserialize)]
struct Groups {
    #[serde(default)]
    groups: Vec<String>,
}
impl openidconnect::AdditionalClaims for Groups {}

type GroupToken = openidconnect::IdToken<
    Groups,
    openidconnect::core::CoreGenderClaim,
    openidconnect::core::CoreJweContentEncryptionAlgorithm,
    CoreJwsSigningAlgorithm,
>;

pub(super) struct Auth {
    groups: Option<(String, String)>,
    origin: String,
    issuer: IssuerUrl,
    id: ClientId,
    secret: ClientSecret,
    subjects: Vec<String>,
    secure: bool,
    http: reqwest::Client,
    provider: tokio::sync::Mutex<Option<(Instant, Client)>>,
    flows: Store<Flow>,
    sessions: Store<User>,
}

fn required(name: &'static str) -> Result<String, &'static str> {
    env::var(name)
        .ok()
        .filter(|s| !s.trim().is_empty())
        .ok_or(name)
}
fn local(url: &Url) -> bool {
    url.scheme() == "http" && url.host_str() == Some("127.0.0.1") && url.port().is_some()
}
fn clean(url: &Url) -> bool {
    url.host().is_some()
        && url.username().is_empty()
        && url.password().is_none()
        && url.fragment().is_none()
        && url.query().is_none()
}
impl Auth {
    pub(super) fn load(bind: IpAddr) -> super::super::Result<Self> {
        let origin = required("PACKMESH_PUBLIC_URL")?;
        let public = Url::parse(&origin).map_err(|_| "invalid PACKMESH_PUBLIC_URL")?;
        let issuer = IssuerUrl::new(required("PACKMESH_OIDC_ISSUER")?)
            .map_err(|_| "invalid PACKMESH_OIDC_ISSUER")?;
        let secure = public.scheme() == "https" && issuer.url().scheme() == "https";
        if !clean(&public)
            || origin != public.origin().ascii_serialization()
            || !clean(issuer.url())
            || !(secure || (bind.is_loopback() && local(&public) && local(issuer.url())))
        {
            return Err("invalid PACKMESH_PUBLIC_URL or PACKMESH_OIDC_ISSUER: HTTPS required outside local development".into());
        }
        let groups = if env::var_os("PACKMESH_OIDC_ADMIN_GROUP").is_some()
            || env::var_os("PACKMESH_OIDC_VIEWER_GROUP").is_some()
        {
            let admin = required("PACKMESH_OIDC_ADMIN_GROUP")?;
            let viewer = required("PACKMESH_OIDC_VIEWER_GROUP")?;
            if admin == viewer || admin.contains('*') || viewer.contains('*') {
                return Err("invalid PACKMESH_OIDC groups".into());
            }
            Some((admin, viewer))
        } else {
            None
        };
        let subjects: Vec<_> = if groups.is_some() {
            vec![]
        } else {
            required("PACKMESH_OIDC_ADMIN_SUBJECTS")?
                .split(',')
                .map(|s| s.trim().to_owned())
                .collect()
        };
        if subjects.iter().any(|s| s.is_empty() || s.contains('*')) {
            return Err("invalid PACKMESH_OIDC_ADMIN_SUBJECTS".into());
        }
        Ok(Self {
            origin,
            issuer,
            secure,
            subjects,
            groups,
            id: ClientId::new(required("PACKMESH_OIDC_CLIENT_ID")?),
            secret: ClientSecret::new(required("PACKMESH_OIDC_CLIENT_SECRET")?),
            http: reqwest::Client::builder()
                .https_only(secure)
                .redirect(reqwest::redirect::Policy::none())
                .timeout(Duration::from_secs(10))
                .build()?,
            provider: tokio::sync::Mutex::new(None),
            flows: Store::new(),
            sessions: Store::new(),
        })
    }
    // Refresh discovery and signing keys on demand without coupling agent sync to IdP availability.
    async fn client(&self) -> Api<Client> {
        let mut cache = self.provider.lock().await;
        if let Some((created, client)) = cache.as_ref()
            && created.elapsed() < Duration::from_secs(300)
        {
            return Ok(client.clone());
        }
        let metadata = CoreProviderMetadata::discover_async(self.issuer.clone(), &self.http)
            .await
            .map_err(|_| UNAVAILABLE)?;
        for endpoint in [
            metadata.authorization_endpoint().url(),
            metadata.token_endpoint().ok_or(UNAVAILABLE)?.url(),
            metadata.jwks_uri().url(),
        ] {
            if !(endpoint.scheme() == "https" || (!self.secure && local(endpoint))) {
                return Err(UNAVAILABLE);
            }
        }
        let callback =
            RedirectUrl::new(format!("{}/auth/callback", self.origin)).map_err(|_| UNAVAILABLE)?;
        let client = CoreClient::from_provider_metadata(
            metadata,
            self.id.clone(),
            Some(self.secret.clone()),
        )
        .set_redirect_uri(callback);
        *cache = Some((Instant::now(), client.clone()));
        Ok(client)
    }
    fn name(&self, kind: &str) -> String {
        format!(
            "{}packmesh_{kind}",
            if self.secure { "__Host-" } else { "" }
        )
    }
    fn cookie(&self, kind: &str, handle: &str, seconds: u64) -> String {
        format!(
            "{}={handle}; Path=/; HttpOnly; SameSite=Lax; Max-Age={seconds}{}",
            self.name(kind),
            if self.secure { "; Secure" } else { "" }
        )
    }
    fn key(&self, headers: &HeaderMap, kind: &str) -> Api<[u8; 32]> {
        let name = self.name(kind);
        let mut matches = headers
            .get_all(header::COOKIE)
            .iter()
            .filter_map(|v| v.to_str().ok())
            .flat_map(|s| s.split(';'))
            .filter_map(|v| v.trim().split_once('='))
            .filter(|(key, _)| *key == name);
        let (_, value) = matches.next().ok_or(DENIED)?;
        if matches.next().is_some() {
            return Err(DENIED);
        }
        Ok(digest(value))
    }
}

pub(super) async fn login(State(f): State<Fleet>) -> Api<Response> {
    let a = &f.auth;
    let client = a.client().await?;
    let (challenge, verifier) = PkceCodeChallenge::new_random_sha256();
    let request = client
        .authorize_url(
            CoreAuthenticationFlow::AuthorizationCode,
            CsrfToken::new_random,
            Nonce::new_random,
        )
        .add_scope(openidconnect::Scope::new("profile".into()))
        .set_pkce_challenge(challenge);
    let request = if a.groups.is_some() {
        request.add_scope(openidconnect::Scope::new("groups".into()))
    } else {
        request
    };
    let (url, state, nonce) = request.url();
    let handle = a.flows.insert(
        Flow {
            state,
            nonce,
            verifier,
        },
        FLOW_TTL,
    )?;
    Ok((
        [(header::SET_COOKIE, a.cookie("flow", &handle, FLOW_TTL))],
        Redirect::to(url.as_str()),
    )
        .into_response())
}
#[derive(Deserialize)]
pub(super) struct Callback {
    state: String,
    code: String,
    iss: Option<String>,
}

pub(super) async fn callback(
    State(f): State<Fleet>,
    h: HeaderMap,
    Query(params): Query<Callback>,
) -> Api<Response> {
    let a = &f.auth;
    let flow = a.flows.remove(a.key(&h, "flow")?)?;
    if !bool::from(
        flow.state
            .secret()
            .as_bytes()
            .ct_eq(params.state.as_bytes()),
    ) || params.iss.is_some_and(|iss| iss != a.issuer.as_str())
    {
        return Err(DENIED);
    }
    let client = a.client().await?;
    let tokens = client
        .exchange_code(AuthorizationCode::new(params.code))
        .map_err(|_| UNAVAILABLE)?
        .set_pkce_verifier(flow.verifier)
        .request_async(&a.http)
        .await
        .map_err(|_| DENIED)?;
    let verifier = client
        .id_token_verifier()
        .set_allowed_algs([CoreJwsSigningAlgorithm::RsaSsaPkcs1V15Sha256]);
    let token: GroupToken = tokens
        .id_token()
        .ok_or(DENIED)?
        .to_string()
        .parse()
        .map_err(|_| DENIED)?;
    let claims = token.claims(&verifier, &flow.nonce).map_err(|_| DENIED)?;
    let now = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_err(|_| UNAVAILABLE)?
        .as_secs() as i64;
    if claims.issue_time().timestamp() > now + 60
        || claims.authorized_party().is_some_and(|id| id != &a.id)
    {
        return Err(DENIED);
    }
    let subject = claims.subject().as_str();
    let name = [
        claims
            .name()
            .and_then(|name| name.get(None))
            .map(|name| name.as_str()),
        claims.preferred_username().map(|name| name.as_str()),
        claims.email().map(|email| email.as_str()),
    ]
    .into_iter()
    .flatten()
    .map(str::trim)
    .find(|name| {
        !name.is_empty() && name.chars().count() <= 100 && !name.contains(char::is_control)
    })
    .map(str::to_owned);
    let memberships = &claims.additional_claims().groups;
    let admin = match &a.groups {
        Some((admin, _)) if memberships.contains(admin) => true,
        Some((_, viewer)) if memberships.contains(viewer) => false,
        None if a.subjects.iter().any(|s| s == subject) => true,
        _ => return Err(Status::FORBIDDEN),
    };
    let ttl = (claims.expiration().timestamp() - now).clamp(0, 3600) as u64;
    if ttl == 0 {
        return Err(DENIED);
    }
    if let Ok(old) = a.key(&h, "session") {
        let _ = a.sessions.remove(old);
    }
    let handle = a.sessions.insert(
        User {
            subject: subject.to_owned(),
            name,
            admin,
        },
        ttl,
    )?;
    Ok((
        axum::response::AppendHeaders([
            (header::SET_COOKIE, a.cookie("session", &handle, ttl)),
            (header::SET_COOKIE, a.cookie("flow", "", 0)),
        ]),
        Redirect::to("/"),
    )
        .into_response())
}

impl Auth {
    pub(super) fn own_origin(&self, origin: &header::HeaderValue) -> bool {
        origin == self.origin.as_str()
    }
    pub(super) fn session(&self, key: &[u8; 32]) -> Api<User> {
        self.sessions
            .0
            .lock()
            .map_err(|_| UNAVAILABLE)?
            .get(key)
            .filter(|(end, _)| *end > Instant::now())
            .map(|(_, s)| s.clone())
            .ok_or(DENIED)
    }
}

pub(super) async fn require_session(
    State(f): State<Fleet>,
    mut req: Request,
    next: Next,
) -> Api<Response> {
    let a = &f.auth;
    let h = req.headers();
    let key = a.key(h, "session")?;
    let user = a.session(&key)?;
    if !req.method().is_safe()
        && ((!user.admin && req.uri().path() != "/auth/logout")
            || h.get(header::ORIGIN)
                != Some(&header::HeaderValue::from_str(&a.origin).map_err(|_| UNAVAILABLE)?)
            || !h.get("x-packmesh").is_some_and(|v| v == "1"))
    {
        return Err(Status::FORBIDDEN);
    }
    req.extensions_mut().insert(key);
    req.extensions_mut().insert(user);
    Ok(next.run(req).await)
}
pub(super) async fn logout(State(f): State<Fleet>, h: HeaderMap) -> Api<Response> {
    let a = &f.auth;
    a.sessions.remove(a.key(&h, "session")?)?;
    f.changes.send_replace(());
    Ok((
        Status::NO_CONTENT,
        [(header::SET_COOKIE, a.cookie("session", "", 0))],
    )
        .into_response())
}
