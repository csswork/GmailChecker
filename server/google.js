import { OAuth2Client } from "google-auth-library";

export const scope = "https://www.googleapis.com/auth/gmail.readonly";
export const modifyScope = "https://www.googleapis.com/auth/gmail.modify";
export const gmailBase = "https://gmail.googleapis.com/gmail/v1/users/me";
export const fail = (status, message) => Object.assign(new Error(message), { status });

export function googleService(config) {
  const verifier = new OAuth2Client();
  const redirect = config.origin + "/oauth/callback";
  function request(url, options = {}) {
    // Use the Google client's transport to honor HTTPS_PROXY from server/.env.
    return verifier.transporter.request({
      url, ...options, redirect: "error", validateStatus: () => true,
      signal: AbortSignal.timeout(15000)
    });
  }
  async function token(params) {
    const { status, data } = await request("https://oauth2.googleapis.com/token", {
      method: "POST", responseType: "json", data: new URLSearchParams({
        client_id: config.clientId, client_secret: config.clientSecret, ...params
      })
    });
    if (data?.error === "invalid_grant") throw fail(401, "Google 授权已失效，请重新连接 Gmail。");
    if (status !== 200 || !data?.access_token) throw fail(503, "Google 授权服务暂不可用。");
    return data;
  }
  async function gmail(path, access, options = {}) {
    const { status, data } = await request(gmailBase + "/" + path, {
      ...options, responseType: "json",
      headers: { Authorization: "Bearer " + access, "Content-Type": "application/json" }
    });
    if (status !== 200) throw fail(503, "暂时无法读取 Gmail，请确认 API 已启用并稍后重试。");
    return data;
  }
  return {
    authorize(state, challenge, canModify = false) {
      const url = new URL("https://accounts.google.com/o/oauth2/v2/auth");
      url.search = new URLSearchParams({ client_id: config.clientId, redirect_uri: redirect,
        response_type: "code", access_type: "offline", scope: canModify ? modifyScope : scope, state, prompt: "select_account consent",
        code_challenge: challenge, code_challenge_method: "S256" });
      return url.href;
    },
    exchange: (code, verifier) => token({ grant_type: "authorization_code", code, redirect_uri: redirect, code_verifier: verifier }),
    refresh: refresh => token({ grant_type: "refresh_token", refresh_token: refresh }),
    profile: access => gmail("profile?fields=emailAddress", access),
    watch: access => gmail("watch", access, { method: "POST", data: { topicName: config.topic } }),
    async revoke(refresh) {
      const { status, data } = await request("https://oauth2.googleapis.com/revoke", {
        method: "POST", data: new URLSearchParams({ token: refresh })
      });
      if (status !== 200 && !(status === 400 && data?.error === "invalid_token")) {
        throw fail(503, "撤销授权暂未完成。");
      }
    },
    async verifyPush(bearer) {
      let payload;
      try {
        const ticket = await verifier.verifyIdToken({ idToken: bearer, audience: config.audience });
        payload = ticket.getPayload();
      } catch { throw fail(403, "Pub/Sub 身份验证失败。"); }
      if (payload?.email !== config.pushIdentity || payload.email_verified !== true) throw fail(403, "Pub/Sub 身份不匹配。");
    }
  };
}
