import { Room } from "./room.js";

export { Room };

const JSON_HEADERS = {
  "content-type": "application/json; charset=utf-8",
  "cache-control": "no-store"
};

function json(data, status = 200) {
  return new Response(JSON.stringify(data), { status, headers: JSON_HEADERS });
}

function validProfile(profile) {
  if (!profile || typeof profile !== "object") return "请先填写个人资料";
  const nickname = String(profile.nickname || "").trim();
  if (!nickname || nickname.length > 12) return "昵称必须为 1–12 个字符";
  const allowed = ["top", "jungle", "mid", "adc", "support"];
  const positions = Array.isArray(profile.positions)
    ? [...new Set(profile.positions.filter((p) => allowed.includes(p)))]
    : [];
  if (positions.length === 0) return "至少选择一个可玩位置";
  return { nickname, positions };
}

function makeRoomCode() {
  const bytes = new Uint32Array(1);
  crypto.getRandomValues(bytes);
  return String(100000 + (bytes[0] % 900000));
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    if (url.pathname === "/api/health") {
      return json({ ok: true, service: "wzry-room" });
    }

    if (url.pathname === "/api/rooms" && request.method === "POST") {
      let body;
      try {
        body = await request.json();
      } catch {
        return json({ error: "请求内容格式不正确" }, 400);
      }

      const profile = validProfile(body.profile);
      if (typeof profile === "string") return json({ error: profile }, 400);

      const userId = String(body.userId || "").trim();
      if (!userId || userId.length > 80) return json({ error: "用户标识无效，请刷新页面重试" }, 400);

      for (let attempt = 0; attempt < 8; attempt++) {
        const roomId = makeRoomCode();
        const id = env.ROOMS.idFromName(roomId);
        const stub = env.ROOMS.get(id);
        const response = await stub.fetch("https://room.internal/create", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ roomId, userId, profile })
        });
        if (response.status === 409) continue;
        if (!response.ok) return json({ error: "创建房间失败，请重试" }, 500);
        return json({ roomId });
      }
      return json({ error: "暂时无法生成房间号，请重试" }, 503);
    }

    const roomMatch = url.pathname.match(/^\/room\/(\d{6})$/);
    if (roomMatch) {
      if (request.headers.get("Upgrade") !== "websocket") {
        const home = new URL("/", request.url);
        return env.ASSETS.fetch(new Request(home, request));
      }
      const id = env.ROOMS.idFromName(roomMatch[1]);
      const target = new URL(request.url);
      target.pathname = "/ws";
      return env.ROOMS.get(id).fetch(new Request(target, request));
    }

    if (url.pathname.startsWith("/api/")) {
      return json({ error: "接口不存在" }, 404);
    }

    return env.ASSETS.fetch(request);
  }
};
