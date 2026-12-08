const POSITIONS = [
  ["top", "对抗路"], ["jungle", "打野"], ["mid", "中路"], ["adc", "发育路"], ["support", "游走"]
];
const STORAGE_KEY = "wzry-room-profile-v1";
const USER_KEY = "wzry-room-user-id-v1";
const $ = (id) => document.getElementById(id);

let profile = loadProfile();
let userId = localStorage.getItem(USER_KEY);
if (!userId) {
  userId = crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}`;
  localStorage.setItem(USER_KEY, userId);
}
let socket = null;
let currentRoomId = null;
let currentRoom = null;
let reconnectTimer = null;
let reconnectAttempts = 0;
let intentionalClose = false;
let toastTimer = null;

function loadProfile() {
  try {
    const value = JSON.parse(localStorage.getItem(STORAGE_KEY) || "null");
    if (value && typeof value.nickname === "string" && Array.isArray(value.positions)) return value;
  } catch {}
  return { nickname: "", positions: [] };
}
function saveProfile() {
  profile = { nickname: profile.nickname.trim(), positions: [...new Set(profile.positions)] };
  localStorage.setItem(STORAGE_KEY, JSON.stringify(profile));
  renderProfile();
}
function toast(message) {
  const el = $("toast");
  el.textContent = message;
  el.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove("show"), 2400);
}
function validProfile() {
  if (!profile.nickname || profile.nickname.length > 12) {
    toast("请填写 1–12 个字符的昵称");
    return false;
  }
  if (!profile.positions.length) {
    toast("请至少选择一个可玩位置");
    return false;
  }
  return true;
}
function renderProfile() {
  $("nickname").value = profile.nickname;
  renderChoices($("positionChoices"), profile.positions);
}
function renderChoices(container, selected) {
  container.querySelectorAll("[data-position]").forEach((button) => {
    button.classList.toggle("selected", selected.includes(button.dataset.position));
  });
}
function bindPositionChoices(container, getSelected, setSelected) {
  container.querySelectorAll("[data-position]").forEach((button) => {
    button.addEventListener("click", () => {
      const position = button.dataset.position;
      const selected = getSelected();
      setSelected(selected.includes(position) ? selected.filter((p) => p !== position) : [...selected, position]);
      renderChoices(container, getSelected());
    });
  });
}
bindPositionChoices($("positionChoices"), () => profile.positions, (value) => { profile.positions = value; });
bindPositionChoices($("modalPositionChoices"), () => profile.positions, (value) => { profile.positions = value; });

$("nickname").addEventListener("input", (event) => { profile.nickname = event.target.value; });
$("saveProfileBtn").addEventListener("click", () => {
  profile.nickname = $("nickname").value.trim();
  if (!validProfile()) return;
  saveProfile();
  toast("资料已保存");
});
$("profileBtn").addEventListener("click", () => {
  $("modalNickname").value = profile.nickname;
  renderChoices($("modalPositionChoices"), profile.positions);
  $("profileModal").classList.remove("hidden");
});
$("closeModalBtn").addEventListener("click", () => $("profileModal").classList.add("hidden"));
$("modalSaveBtn").addEventListener("click", () => {
  profile.nickname = $("modalNickname").value.trim();
  if (!validProfile()) return;
  saveProfile();
  $("profileModal").classList.add("hidden");
  if (socket && socket.readyState === WebSocket.OPEN) {
    socket.send(JSON.stringify({ type: "update_profile", profile }));
  }
  toast("资料已更新");
});

function showView(view) {
  $("homeView").classList.toggle("hidden", view !== "home");
  $("roomView").classList.toggle("hidden", view !== "room");
}
function getRoomFromUrl() {
  const match = location.pathname.match(/^\/room\/(\d{6})$/);
  return match ? match[1] : null;
}
async function api(path, options = {}) {
  const response = await fetch(path, {
    ...options,
    headers: { "content-type": "application/json", ...(options.headers || {}) }
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || "请求失败，请稍后重试");
  return data;
}
async function createRoom() {
  profile.nickname = $("nickname").value.trim();
  if (!validProfile()) return;
  saveProfile();
  $("createRoomBtn").disabled = true;
  try {
    const data = await api("/api/rooms", {
      method: "POST",
      body: JSON.stringify({ userId, profile })
    });
    await enterRoom(data.roomId);
  } catch (error) {
    toast(error.message);
  } finally {
    $("createRoomBtn").disabled = false;
  }
}
async function joinRoom(roomId) {
  profile.nickname = $("nickname").value.trim();
  if (!validProfile()) return;
  saveProfile();
  if (!/^\d{6}$/.test(roomId)) {
    toast("请输入正确的 6 位房间号");
    return;
  }
  await enterRoom(roomId);
}
async function enterRoom(roomId) {
  if (socket) {
    intentionalClose = true;
    socket.close();
    socket = null;
  }
  clearTimeout(reconnectTimer);
  reconnectAttempts = 0;
  currentRoomId = roomId;
  currentRoom = null;
  history.pushState({}, "", `/room/${roomId}`);
  $("roomCodeDisplay").textContent = roomId;
  $("roomSubtitle").textContent = "正在连接房间…";
  $("membersList").innerHTML = '<div class="empty-slot">正在连接…</div>';
  $("roomNotice").classList.add("hidden");
  showView("room");
  connectSocket();
}
function connectSocket() {
  if (!currentRoomId) return;
  intentionalClose = false;
  const scheme = location.protocol === "https:" ? "wss:" : "ws:";
  socket = new WebSocket(`${scheme}//${location.host}/room/${currentRoomId}`);
  socket.addEventListener("open", () => {
    reconnectAttempts = 0;
    socket.send(JSON.stringify({ type: "join", userId, profile }));
  });
  socket.addEventListener("message", (event) => {
    let message;
    try { message = JSON.parse(event.data); } catch { return; }
    if (message.type === "error") {
      toast(message.message || "发生错误");
      if (!currentRoom) setTimeout(() => returnToHome(), 500);
      return;
    }
    if (message.type === "dissolved") {
      toast(message.message || "房间已结束");
      returnToHome(false);
      return;
    }
    if (message.room) {
      currentRoom = message.room;
      renderRoom();
    }
  });
  socket.addEventListener("close", () => {
    if (!intentionalClose && currentRoomId) {
      reconnectAttempts += 1;
      if (reconnectAttempts > 5) {
        toast("房间连接失败，可能已过期或服务暂不可用");
        returnToHome();
        return;
      }
      $("roomSubtitle").textContent = "连接中断，正在尝试重连…";
      reconnectTimer = setTimeout(connectSocket, 1800);
    }
  });
  socket.addEventListener("error", () => {});
}
function renderRoom() {
  if (!currentRoom) return;
  const members = currentRoom.members || [];
  const isHost = currentRoom.hostId === userId;
  $("memberCount").textContent = members.length;
  $("roomCodeDisplay").textContent = currentRoom.roomId;
  $("roomSubtitle").textContent = isHost ? "你是房主，可以开始匹配" : "等待房主开始匹配";
  $("roomStatus").textContent = currentRoom.status === "matched" ? "已完成匹配" : "等待中";
  $("roomStatus").classList.toggle("success", currentRoom.status === "matched");
  $("membersList").innerHTML = "";
  for (const member of members) {
    const row = document.createElement("div");
    row.className = `member${member.online ? "" : " offline"}`;
    const avatar = document.createElement("div");
    avatar.className = "avatar";
    avatar.textContent = (member.nickname || "?").slice(0, 1);
    const info = document.createElement("div");
    info.className = "member-info";
    const name = document.createElement("div");
    name.className = "member-name";
    name.textContent = member.nickname;
    const meta = document.createElement("div");
    meta.className = "member-meta";
    if (member.isHost) {
      const tag = document.createElement("span");
      tag.className = "mini-tag host-tag";
      tag.textContent = "房主";
      meta.append(tag);
    }
    for (const position of member.positions) {
      const tag = document.createElement("span");
      tag.className = "mini-tag";
      tag.textContent = positionName(position);
      meta.append(tag);
    }
    if (!member.online) {
      const tag = document.createElement("span");
      tag.className = "mini-tag offline-tag";
      tag.textContent = "离线";
      meta.append(tag);
    }
    info.append(name, meta);
    row.append(avatar, info);
    $("membersList").append(row);
  }
  $("matchBtn").classList.toggle("hidden", !isHost || currentRoom.status === "matched");
  $("rematchBtn").classList.toggle("hidden", !isHost || currentRoom.status !== "matched");
  $("dissolveBtn").classList.toggle("hidden", !isHost);
  $("resultPanel").classList.toggle("hidden", currentRoom.status !== "matched" || !currentRoom.result);
  if (currentRoom.result) renderTeams(currentRoom.result.teams);
  $("matchBtn").disabled = members.length !== 10;
  $("matchBtn").textContent = members.length === 10 ? "开始随机匹配" : `等待成员加入（${members.length}/10）`;
  $("roomNotice").classList.toggle("hidden", members.length !== 10 && currentRoom.status !== "matched");
  $("roomNotice").textContent = members.length !== 10 ? `还需要 ${10 - members.length} 位玩家加入。房主满 10 人后即可开始匹配。` : "";
}
function positionName(position) {
  return (POSITIONS.find(([key]) => key === position) || [position, position])[1];
}
function renderTeams(teams) {
  $("teams").innerHTML = "";
  teams.forEach((team, index) => {
    const card = document.createElement("div");
    card.className = `team${index === 1 ? " red" : ""}`;
    const title = document.createElement("div");
    title.className = "team-title";
    title.textContent = team.name;
    const lineup = document.createElement("div");
    lineup.className = "lineup";
    team.lineup.forEach((player) => {
      const row = document.createElement("div");
      row.className = "lineup-row";
      const position = document.createElement("span");
      position.className = "lineup-position";
      position.textContent = player.positionName;
      const nickname = document.createElement("span");
      nickname.className = "lineup-name";
      nickname.textContent = player.nickname;
      row.append(position, nickname);
      lineup.append(row);
    });
    card.append(title, lineup);
    $("teams").append(card);
  });
}
function send(type) {
  if (!socket || socket.readyState !== WebSocket.OPEN) {
    toast("房间连接中，请稍后再试");
    return;
  }
  socket.send(JSON.stringify({ type }));
}
function returnToHome(clearUrl = true) {
  intentionalClose = true;
  clearTimeout(reconnectTimer);
  if (socket) socket.close();
  socket = null;
  currentRoomId = null;
  currentRoom = null;
  if (clearUrl) history.pushState({}, "", "/");
  showView("home");
}
$("createRoomBtn").addEventListener("click", createRoom);
$("joinRoomBtn").addEventListener("click", () => joinRoom($("roomCodeInput").value.trim()));
$("roomCodeInput").addEventListener("input", (event) => {
  event.target.value = event.target.value.replace(/\D/g, "").slice(0, 6);
});
$("matchBtn").addEventListener("click", () => send("match"));
$("rematchBtn").addEventListener("click", () => {
  if (confirm("确定重新匹配吗？当前分组结果将被清除。")) send("rematch");
});
$("leaveBtn").addEventListener("click", () => {
  if (!currentRoomId) return;
  if (!confirm("确定退出当前房间吗？")) return;
  send("leave");
  setTimeout(() => returnToHome(), 80);
});
$("dissolveBtn").addEventListener("click", () => {
  if (confirm("确定解散房间吗？所有成员都会被移出房间。")) send("dissolve");
});
$("copyCodeBtn").addEventListener("click", async () => {
  if (!currentRoomId) return;
  try { await navigator.clipboard.writeText(currentRoomId); toast("房间号已复制"); }
  catch { toast(`房间号：${currentRoomId}`); }
});
$("shareBtn").addEventListener("click", async () => {
  const shareData = { title: "王者开黑房间", text: `加入我的王者开黑房间：${currentRoomId}`, url: location.href };
  try {
    if (navigator.share) await navigator.share(shareData);
    else {
      await navigator.clipboard.writeText(location.href);
      toast("邀请链接已复制");
    }
  } catch (error) {
    if (error.name !== "AbortError") toast("分享失败，请复制浏览器地址栏链接");
  }
});
window.addEventListener("popstate", () => {
  const roomId = getRoomFromUrl();
  if (roomId) enterRoom(roomId);
  else returnToHome(false);
});

renderProfile();
const initialRoomId = getRoomFromUrl();
if (initialRoomId) {
  // 深链接访问时，资料尚未填写则先回首页。
  if (validProfileSilent()) enterRoom(initialRoomId);
  else {
    history.replaceState({}, "", "/");
    showView("home");
    toast("请先填写昵称和可玩位置，再加入房间");
  }
} else {
  showView("home");
}
function validProfileSilent() {
  return !!profile.nickname && profile.nickname.length <= 12 && profile.positions.length > 0;
}
