const POSITIONS = ["top", "jungle", "mid", "adc", "support"];
const POSITION_NAMES = {
  top: "对抗路",
  jungle: "打野",
  mid: "中路",
  adc: "发育路",
  support: "游走"
};

function response(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" }
  });
}

function shuffle(items) {
  const result = [...items];
  for (let i = result.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [result[i], result[j]] = [result[j], result[i]];
  }
  return result;
}

function validateProfile(profile) {
  if (!profile || typeof profile !== "object") return null;
  const nickname = String(profile.nickname || "").trim();
  const positions = Array.isArray(profile.positions)
    ? [...new Set(profile.positions.filter((p) => POSITIONS.includes(p)))]
    : [];
  if (!nickname || nickname.length > 12 || positions.length === 0) return null;
  return { nickname, positions };
}

function solveTeams(members) {
  const candidates = Object.fromEntries(
    POSITIONS.map((position) => [
      position,
      shuffle(members.filter((member) => member.positions.includes(position)))
    ])
  );

  const missing = POSITIONS.filter((position) => candidates[position].length === 0);
  if (missing.length) {
    return { error: `以下位置无人选择：${missing.map((p) => POSITION_NAMES[p]).join("、")}` };
  }

  const insufficient = POSITIONS.filter((position) => candidates[position].length < 2);
  if (insufficient.length) {
    return { error: `以下位置至少需要两名玩家选择：${insufficient.map((p) => POSITION_NAMES[p]).join("、")}` };
  }

  const assigned = new Set();
  const blue = {};
  const red = {};

  function search(remaining) {
    if (remaining.length === 0) return true;

    // 每一步优先处理当前可选人数最少的位置，减少搜索分支。
    const ordered = [...remaining].sort((a, b) => {
      const countA = candidates[a].filter((m) => !assigned.has(m.userId)).length;
      const countB = candidates[b].filter((m) => !assigned.has(m.userId)).length;
      return countA - countB;
    });
    const position = ordered[0];
    const available = shuffle(candidates[position].filter((m) => !assigned.has(m.userId)));
    if (available.length < 2) return false;

    for (let i = 0; i < available.length; i++) {
      for (let j = i + 1; j < available.length; j++) {
        const first = available[i];
        const second = available[j];
        const orientations = Math.random() < 0.5
          ? [[first, second], [second, first]]
          : [[second, first], [first, second]];

        for (const [blueMember, redMember] of orientations) {
          assigned.add(blueMember.userId);
          assigned.add(redMember.userId);
          blue[position] = blueMember;
          red[position] = redMember;

          const next = remaining.filter((p) => p !== position);
          if (search(next)) return true;

          delete blue[position];
          delete red[position];
          assigned.delete(blueMember.userId);
          assigned.delete(redMember.userId);
        }
      }
    }
    return false;
  }

  if (!search([...POSITIONS])) {
    return { error: "当前位置组合无法组成两支各含五路的队伍，请调整成员位置后重试" };
  }

  const lineup = (team) => POSITIONS.map((position) => ({
    position,
    positionName: POSITION_NAMES[position],
    userId: team[position].userId,
    nickname: team[position].nickname,
    positions: team[position].positions
  }));

  return {
    teams: [
      { name: "蓝队", lineup: lineup(blue) },
      { name: "红队", lineup: lineup(red) }
    ],
    matchedAt: Date.now()
  };
}

export class Room {
  constructor(state, env) {
    this.state = state;
    this.env = env;
    this.room = null;
    this.sockets = new Map();
  }

  async fetch(request) {
    const url = new URL(request.url);

    if (url.pathname === "/create" && request.method === "POST") {
      const body = await request.json();
      if (this.room && this.room.createdAt > Date.now() - 12 * 60 * 60 * 1000) {
        return response({ error: "房间号冲突" }, 409);
      }
      this.room = {
        roomId: body.roomId,
        hostId: body.userId,
        status: "waiting",
        members: [{
          userId: body.userId,
          nickname: body.profile.nickname,
          positions: body.profile.positions,
          isHost: true,
          online: false,
          joinedAt: Date.now()
        }],
        result: null,
        createdAt: Date.now(),
        lastActiveAt: Date.now()
      };
      return response({ ok: true });
    }

    if (url.pathname === "/state") {
      if (!this.isRoomAlive()) return response({ error: "房间不存在或已失效" }, 404);
      return response(this.snapshot());
    }

    if (url.pathname === "/close" && request.method === "POST") {
      this.destroyRoom("房间已结束");
      return response({ ok: true });
    }

    if (url.pathname === "/ws") {
      if (!this.isRoomAlive()) return response({ error: "房间不存在或已失效" }, 404);
      if (request.headers.get("Upgrade") !== "websocket") {
        return new Response("WebSocket upgrade required", { status: 426 });
      }
      const pair = new WebSocketPair();
      const client = pair[0];
      const server = pair[1];
      server.accept();
      server.addEventListener("message", (event) => this.onMessage(server, event.data));
      server.addEventListener("close", () => this.onClose(server));
      server.addEventListener("error", () => this.onClose(server));
      return new Response(null, { status: 101, webSocket: client });
    }

    return response({ error: "接口不存在" }, 404);
  }

  isRoomAlive() {
    if (!this.room) return false;
    if (Date.now() - this.room.createdAt > 12 * 60 * 60 * 1000) {
      this.destroyRoom("房间已过期");
      return false;
    }
    return true;
  }

  snapshot() {
    return {
      roomId: this.room.roomId,
      hostId: this.room.hostId,
      status: this.room.status,
      members: this.room.members.map((m) => ({
        userId: m.userId,
        nickname: m.nickname,
        positions: m.positions,
        isHost: m.userId === this.room.hostId,
        online: m.online,
        joinedAt: m.joinedAt
      })),
      result: this.room.result,
      createdAt: this.room.createdAt
    };
  }

  broadcast(type, extra = {}) {
    const payload = JSON.stringify({ type, ...extra, room: this.snapshot() });
    for (const socket of this.sockets.keys()) {
      try { socket.send(payload); } catch { this.onClose(socket); }
    }
  }

  send(socket, type, extra = {}) {
    try { socket.send(JSON.stringify({ type, ...extra, room: this.room ? this.snapshot() : null })); } catch {}
  }

  onMessage(socket, raw) {
    let message;
    try { message = JSON.parse(raw); } catch { return; }
    if (!this.isRoomAlive()) {
      this.send(socket, "error", { message: "房间不存在或已失效" });
      try { socket.close(1008, "room expired"); } catch {}
      return;
    }

    if (message.type === "join") {
      const userId = String(message.userId || "").trim();
      const profile = validateProfile(message.profile);
      if (!userId || userId.length > 80 || !profile) {
        this.send(socket, "error", { message: "个人资料不完整，请返回首页修改" });
        socket.close(1008, "invalid profile");
        return;
      }

      const existing = this.room.members.find((m) => m.userId === userId);
      if (!existing && this.room.status !== "waiting") {
        this.send(socket, "error", { message: "本房间已经开始匹配，暂时不能加入" });
        socket.close(1008, "room matched");
        return;
      }
      if (!existing && this.room.members.length >= 10) {
        this.send(socket, "error", { message: "房间已满，无法加入" });
        socket.close(1008, "room full");
        return;
      }

      if (existing) {
        for (const [oldSocket, oldUserId] of this.sockets.entries()) {
          if (oldUserId === userId && oldSocket !== socket) {
            try { oldSocket.close(1000, "reconnected"); } catch {}
            this.sockets.delete(oldSocket);
          }
        }
        existing.nickname = profile.nickname;
        existing.positions = profile.positions;
        existing.online = true;
      } else {
        this.room.members.push({
          userId,
          nickname: profile.nickname,
          positions: profile.positions,
          isHost: false,
          online: true,
          joinedAt: Date.now()
        });
      }

      this.sockets.set(socket, userId);
      this.room.lastActiveAt = Date.now();
      this.broadcast("room_update");
      return;
    }

    const userId = this.sockets.get(socket);
    if (!userId) return;
    const member = this.room.members.find((m) => m.userId === userId);
    if (!member) return;

    if (message.type === "update_profile") {
      const profile = validateProfile(message.profile);
      if (!profile) {
        this.send(socket, "error", { message: "昵称或位置资料不合法" });
        return;
      }
      if (this.room.status === "matched") {
        this.send(socket, "error", { message: "匹配完成后不能修改资料，请由房主重新匹配" });
        return;
      }
      member.nickname = profile.nickname;
      member.positions = profile.positions;
      this.room.lastActiveAt = Date.now();
      this.broadcast("room_update");
      return;
    }

    if (message.type === "leave") {
      this.removeMember(userId, socket);
      try { socket.close(1000, "left room"); } catch {}
      return;
    }

    if (message.type === "match" || message.type === "rematch") {
      if (userId !== this.room.hostId) {
        this.send(socket, "error", { message: "只有房主可以开始或重新匹配" });
        return;
      }
      if (this.room.members.length !== 10) {
        this.send(socket, "error", { message: `当前有 ${this.room.members.length} 人，需要正好 10 人才能匹配` });
        return;
      }
      const invalid = this.room.members.find((m) => !validateProfile(m));
      if (invalid) {
        this.send(socket, "error", { message: `${invalid.nickname || "有成员"}的资料不完整` });
        return;
      }
      const result = solveTeams(this.room.members);
      if (result.error) {
        this.send(socket, "error", { message: result.error });
        return;
      }
      this.room.status = "matched";
      this.room.result = result;
      this.room.lastActiveAt = Date.now();
      this.broadcast("matched");
      return;
    }

    if (message.type === "dissolve") {
      if (userId !== this.room.hostId) {
        this.send(socket, "error", { message: "只有房主可以解散房间" });
        return;
      }
      this.destroyRoom("房主已解散房间");
      return;
    }

    if (message.type === "ping") {
      this.send(socket, "pong");
    }
  }

  onClose(socket) {
    const userId = this.sockets.get(socket);
    this.sockets.delete(socket);
    if (!userId || !this.room) return;
    const member = this.room.members.find((m) => m.userId === userId);
    if (!member) return;
    const stillConnected = [...this.sockets.values()].includes(userId);
    if (stillConnected) return;
    member.online = false;

    // 短暂断线不立即转移房主，给刷新页面/网络重连留出机会。
    // 主动退出时由 removeMember 负责转移房主。
    if ([...this.sockets.keys()].length > 0) this.broadcast("room_update");
  }

  removeMember(userId, socket) {
    if (!this.room) return;
    this.sockets.delete(socket);
    this.room.members = this.room.members.filter((m) => m.userId !== userId);
    if (this.room.members.length === 0) {
      this.room = null;
      return;
    }
    if (this.room.hostId === userId) {
      const nextHost = this.room.members
        .filter((m) => m.online)
        .sort((a, b) => a.joinedAt - b.joinedAt)[0] || this.room.members[0];
      this.room.hostId = nextHost.userId;
    }
    if (this.room.status === "matched") {
      this.room.status = "waiting";
      this.room.result = null;
    }
    this.broadcast("room_update");
  }

  destroyRoom(reason) {
    if (!this.room) return;
    const payload = JSON.stringify({ type: "dissolved", message: reason, room: null });
    for (const socket of this.sockets.keys()) {
      try { socket.send(payload); socket.close(1000, reason); } catch {}
    }
    this.sockets.clear();
    this.room = null;
  }
}
