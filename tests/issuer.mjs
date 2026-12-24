// Ephemeral loopback OIDC provider. No credentials or keys leave the test process tree.
import { createServer } from 'node:http';
import { createHash, generateKeyPairSync, randomBytes, sign } from 'node:crypto';

const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const client = process.env.PACKMESH_OIDC_CLIENT_ID;
const auth = 'Basic ' + Buffer.from(`${client}:${process.env.PACKMESH_OIDC_CLIENT_SECRET}`).toString('base64');
const callback = process.env.PACKMESH_PUBLIC_URL + '/auth/callback';
const codes = new Map();
const encode = value => Buffer.from(JSON.stringify(value)).toString('base64url');
const random = () => randomBytes(32).toString('base64url');
let issuer;
const server = createServer(async (req, res) => {
  const { pathname, searchParams: q } = new URL(req.url, issuer);
  function json(data, status=200) {
    res.writeHead(status, {'Content-Type':'application/json'});
    res.end(JSON.stringify(data));
  }
  if (pathname === '/.well-known/openid-configuration') return json({
    issuer, authorization_endpoint: issuer+'/authorize', token_endpoint: issuer+'/token',
    jwks_uri: issuer+'/keys', response_types_supported: ['code'],
    id_token_signing_alg_values_supported: ['RS256'], subject_types_supported: ['public'],
    token_endpoint_auth_methods_supported: ['client_secret_basic'],
  });
  if (pathname === '/keys') return json({keys:[{...publicKey.export({format:'jwk'}),kid:'local',alg:'RS256',use:'sig'}]});
  if (pathname === '/authorize' && q.get('client_id') === client && q.get('redirect_uri') === callback &&
      q.get('response_type') === 'code' && q.get('scope').split(' ').includes('openid') &&
      q.get('code_challenge_method') === 'S256' && q.get('nonce') && q.get('state')) {
    const code = random();
    codes.set(code,q);
    res.writeHead(302,{Location:callback+'?'+new URLSearchParams({code,state:q.get('state')})});
    return res.end();
  }
  if (pathname === '/token' && req.headers.authorization === auth) {
    let body = '';
    for await (const chunk of req) body+=chunk;
    const params = new URLSearchParams(body);
    const request = codes.get(params.get('code'));
    codes.delete(params.get('code'));
    const challenge = createHash('sha256').update(params.get('code_verifier') || '').digest('base64url');
    if (!request || request.get('code_challenge') !== challenge || params.get('redirect_uri') !== callback)
      return json({error:'invalid_grant'},400);
    const now = Math.floor(Date.now()/1000);
    const claims = {iss:issuer, sub:'test-admin', aud:client, nonce:request.get('nonce'), iat:now, exp:now+600};
    const mode = request.get('fixture');
    if (request.get('scope').split(' ').includes('groups') && mode !== 'outsider') {
      claims.groups = mode === 'viewer' ? ['readers'] : ['operators'];
      if (mode === 'viewer') claims.sub = 'test-viewer';
    }
    if (request.get('scope').split(' ').includes('profile') && mode !== 'viewer') claims.name = 'Test Admin';
    const invalid = {outsider:{sub:'unlisted'},nonce:{nonce:random()},issuer:{iss:'https://invalid.example'},
      audience:{aud:'other'},expired:{exp:now-600},azp:{azp:'other'}, future:{iat:now+3600}};
    Object.assign(claims,invalid[mode]);
    const data = encode({alg:'RS256',kid:'local',typ:'JWT'})+'.'+encode(claims);
    const signature = sign('RSA-SHA256',Buffer.from(data),privateKey);
    if(mode === 'signature') signature[0]^=1;
    return json({access_token:random(),token_type:'Bearer',id_token:data+'.'+signature.toString('base64url')});
  }
  json({error:'bad_request'},400);
});
server.listen(0,'127.0.0.1',()=>{
  issuer='http://127.0.0.1:'+server.address().port;
  console.log(issuer);
});
