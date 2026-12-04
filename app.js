import { firebaseConfig } from "./firebase-config.js";
import { initializeApp } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js";
import {
  getAuth, GoogleAuthProvider, signInWithPopup, signInWithRedirect, getRedirectResult,
  onAuthStateChanged, signOut, deleteUser, reauthenticateWithPopup
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";
import {
  getFirestore, collection, doc, getDoc, getDocs, setDoc, updateDoc, deleteDoc,
  query, where, orderBy, limit, onSnapshot, arrayUnion, arrayRemove, deleteField, writeBatch
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";

const MAX_MEMBERS = 8;
const EMOJIS = ["📸","💛","🏠","👯","🌻","🍜","🏀","⛳","🎧","🌙","🐶","✈️"];
const $ = (id) => document.getElementById(id);
const show = (el, on = true) => { (typeof el === "string" ? $(el) : el).hidden = !on; };
const VIEWS = ["v-setup","v-loading","v-landing","v-join","v-circles","v-circle"];
const view = (id) => { VIEWS.forEach((v) => show(v, v === id)); show("appFoot", ["v-circles","v-circle","v-join"].includes(id)); window.scrollTo(0, 0); };

/* ---------- theme (shared with ayank.org) ---------- */
$("themeBtn").addEventListener("click", () => {
  const root = document.documentElement;
  const next = root.getAttribute("data-theme") === "light" ? "dark" : "light";
  root.setAttribute("data-theme", next);
  try { localStorage.setItem("theme", next); } catch (e) {}
});

/* ---------- small helpers ---------- */
const pad = (n) => String(n).padStart(2, "0");
const ymd = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
function dayLabel(s) {
  const t = new Date(); if (s === ymd(t)) return "Today";
  t.setDate(t.getDate() - 1); if (s === ymd(t)) return "Yesterday";
  const [Y, M, D] = s.split("-").map(Number); const d = new Date(Y, M - 1, D);
  return d.toLocaleDateString(undefined, { weekday: "long", month: "long", day: "numeric", year: d.getFullYear() === new Date().getFullYear() ? undefined : "numeric" });
}
const firstName = (n) => (n || "").trim().split(/\s+/)[0] || "Someone";
const initials = (n) => (n || "?").trim().split(/\s+/).map((w) => w[0]).slice(0, 2).join("").toUpperCase();
function faceEl(info, cls = "face") {
  const el = document.createElement("span"); el.className = cls;
  if (info && info.p) { const i = document.createElement("img"); i.src = info.p; i.alt = ""; i.referrerPolicy = "no-referrer"; el.appendChild(i); }
  else el.textContent = initials(info && info.n);
  el.title = (info && info.n) || "";
  return el;
}
let toastTimer;
function toast(msg) {
  document.querySelectorAll(".toast").forEach((t) => t.remove());
  const t = document.createElement("div"); t.className = "toast"; t.textContent = msg;
  document.body.appendChild(t); clearTimeout(toastTimer); toastTimer = setTimeout(() => t.remove(), 2600);
}
function err(id, msg) { const el = $(id); el.textContent = msg || ""; show(el, !!msg); }

/* ---------- modals ---------- */
function openModal(id) { show(id, true); }
function closeModal(id) { show(id, false); }
document.querySelectorAll(".modal").forEach((m) => {
  m.addEventListener("click", (e) => { if (e.target === m || e.target.closest("[data-close]")) closeModal(m.id); });
});
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape") document.querySelectorAll(".modal:not([hidden])").forEach((m) => closeModal(m.id));
});
function confirmBox(title, text, yes = "Yes, do it") {
  return new Promise((resolve) => {
    $("confirmTitle").textContent = title; $("confirmText").textContent = text; $("confirmYes").textContent = yes;
    openModal("m-confirm");
    const done = (v) => { closeModal("m-confirm"); $("confirmYes").onclick = null; obs.disconnect(); resolve(v); };
    $("confirmYes").onclick = () => done(true);
    const obs = new MutationObserver(() => { if ($("m-confirm").hidden) done(false); });
    obs.observe($("m-confirm"), { attributes: true, attributeFilter: ["hidden"] });
  });
}

/* ---------- image compression (fits one Firestore document) ---------- */
async function compressImage(file) {
  let src;
  try { src = await createImageBitmap(file, { imageOrientation: "from-image" }); }
  catch (e) {
    src = await new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = rej; i.src = URL.createObjectURL(file); });
  }
  let max = 1440, q = 0.8, out = "";
  for (let n = 0; n < 8; n++) {
    const s = Math.min(1, max / Math.max(src.width, src.height));
    const c = document.createElement("canvas"); c.width = Math.round(src.width * s); c.height = Math.round(src.height * s);
    c.getContext("2d").drawImage(src, 0, 0, c.width, c.height);
    out = c.toDataURL("image/jpeg", q);
    if (out.length < 700000) return out;
    if (q > 0.6) q -= 0.08; else max = Math.round(max * 0.8);
  }
  return out;
}

/* ---------- Firebase ---------- */
const configured = firebaseConfig && firebaseConfig.apiKey && !/PASTE/i.test(firebaseConfig.apiKey);
if (!configured) { view("v-setup"); throw new Error("Add your Firebase config to dayframe/firebase-config.js"); }

const fb = initializeApp(firebaseConfig);
const auth = getAuth(fb);
const db = getFirestore(fb);
const provider = new GoogleAuthProvider();
provider.setCustomParameters({ prompt: "select_account" });

let me = null;
let unsubCircles = null, unsubCircle = null, unsubFeed = null;
let circles = [];
let current = null;          // current circle {id, ...data}
let openEntry = null;
let freshId = null;
const imgCache = new Map();

const params = new URLSearchParams(location.search);
let pendingJoin = params.get("join");

async function signIn() {
  document.querySelectorAll(".signin-err").forEach((e) => show(e, false));
  try { await signInWithPopup(auth, provider); }
  catch (e) {
    if (["auth/popup-blocked","auth/operation-not-supported-in-this-environment","auth/cancelled-popup-request"].includes(e.code)) {
      await signInWithRedirect(auth, provider);
    } else if (e.code !== "auth/popup-closed-by-user") {
      document.querySelectorAll(".signin-err").forEach((el) => { el.textContent = "Couldn't sign you in. Please try again."; show(el, true); });
    }
  }
}
document.querySelectorAll(".signin").forEach((b) => b.addEventListener("click", signIn));
getRedirectResult(auth).catch(() => {});

function stopAll() {
  [unsubCircles, unsubCircle, unsubFeed].forEach((u) => u && u());
  unsubCircles = unsubCircle = unsubFeed = null;
}

onAuthStateChanged(auth, (user) => {
  me = user; stopAll();
  const meBtn = $("meBtn");
  if (!user) {
    show(meBtn, false);
    if (pendingJoin) return showJoinSignedOut();
    return view("v-landing");
  }
  meBtn.innerHTML = ""; meBtn.appendChild(faceEl({ n: user.displayName, p: user.photoURL }, "avatar")); show(meBtn, true);
  watchCircles();
  if (pendingJoin) return showJoin(pendingJoin);
  route();
});

/* ---------- routing ---------- */
window.addEventListener("hashchange", () => { if (me) route(); });
function route() {
  const m = location.hash.match(/^#c\/([A-Za-z0-9]+)/);
  if (m) openCircle(m[1]); else showCircles();
}
function go(hash) { if (location.hash === hash) route(); else location.hash = hash; }
$("backBtn").addEventListener("click", () => go("#"));

/* ---------- my circles ---------- */
function watchCircles() {
  const q = query(collection(db, "circles"), where("members", "array-contains", me.uid));
  unsubCircles = onSnapshot(q, (snap) => {
    circles = snap.docs.map((d) => ({ id: d.id, ...d.data() })).sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
    if (!$("v-circles").hidden) renderCircles();
  }, () => toast("Couldn't load your circles."));
}
function showCircles() {
  if (unsubFeed) { unsubFeed(); unsubFeed = null; }
  if (unsubCircle) { unsubCircle(); unsubCircle = null; }
  current = null;
  $("hiName").textContent = `Hey ${firstName(me.displayName)}`;
  view("v-circles"); renderCircles();
}
function renderCircles() {
  const list = $("circleList"); list.innerHTML = "";
  show("noCircles", circles.length === 0); show(list, circles.length > 0);
  circles.forEach((c) => {
    const b = document.createElement("button"); b.type = "button"; b.className = "circle-card";
    b.innerHTML = `<div class="em"></div><h3></h3><div class="meta"></div><div class="faces"></div>`;
    b.querySelector(".em").textContent = c.emoji || "📸";
    b.querySelector("h3").textContent = c.name;
    b.querySelector(".meta").textContent = `${c.members.length} ${c.members.length === 1 ? "person" : "people"}${c.ownerId === me.uid ? " · you started it" : ""}`;
    const faces = b.querySelector(".faces");
    c.members.slice(0, 8).forEach((uid) => faces.appendChild(faceEl((c.memberNames || {})[uid])));
    b.addEventListener("click", () => go(`#c/${c.id}`));
    list.appendChild(b);
  });
}

/* ---------- create circle ---------- */
let pickedEmoji = EMOJIS[0];
EMOJIS.forEach((e) => {
  const b = document.createElement("button"); b.type = "button"; b.textContent = e;
  b.addEventListener("click", () => { pickedEmoji = e; [...$("emojiRow").children].forEach((x) => x.classList.toggle("on", x === b)); });
  $("emojiRow").appendChild(b);
});
function openNew() {
  $("newForm").reset(); err("newErr"); pickedEmoji = EMOJIS[0];
  [...$("emojiRow").children].forEach((x, i) => x.classList.toggle("on", i === 0));
  openModal("m-new"); setTimeout(() => $("newName").focus(), 50);
}
$("newCircleBtn").addEventListener("click", openNew);
$("newCircleBtn2").addEventListener("click", openNew);
$("newForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  const name = $("newName").value.trim();
  if (!name) return err("newErr", "Give your circle a name.");
  const btn = $("newSubmit"); btn.disabled = true; btn.textContent = "Creating…";
  try {
    const ref = doc(collection(db, "circles"));
    await setDoc(ref, {
      name, emoji: pickedEmoji, ownerId: me.uid, members: [me.uid],
      memberNames: { [me.uid]: { n: me.displayName || "", p: me.photoURL || "" } },
      createdAt: Date.now()
    });
    closeModal("m-new"); go(`#c/${ref.id}`);
    setTimeout(openInvite, 400);
  } catch (e2) { err("newErr", "Couldn't create that circle. Please try again."); }
  finally { btn.disabled = false; btn.textContent = "Create"; }
});

/* ---------- one circle ---------- */
function openCircle(id) {
  if (unsubCircle) unsubCircle();
  if (unsubFeed) unsubFeed();
  view("v-circle");
  $("feed").innerHTML = ""; show("noPhotos", false);
  unsubCircle = onSnapshot(doc(db, "circles", id), (snap) => {
    if (!snap.exists() || !(snap.data().members || []).includes(me.uid)) {
      toast("You're not in that circle anymore."); return go("#");
    }
    current = { id, ...snap.data() };
    $("cEmoji").textContent = current.emoji || "📸";
    $("cName").textContent = current.name;
    const faces = $("cFaces"); faces.innerHTML = "";
    current.members.forEach((uid) => faces.appendChild(faceEl((current.memberNames || {})[uid])));
    if (!$("m-settings").hidden) renderSettings();
  }, () => { toast("You don't have access to that circle."); go("#"); });

  const q = query(collection(db, "circles", id, "entries"), orderBy("addedAt", "desc"), limit(400));
  unsubFeed = onSnapshot(q, (snap) => renderFeed(snap.docs.map((d) => ({ id: d.id, ...d.data() }))),
    () => {});
}

const io = new IntersectionObserver((ents) => ents.forEach((en) => {
  if (!en.isIntersecting) return; io.unobserve(en.target); loadImg(en.target);
}), { rootMargin: "500px 0px" });
async function fetchImg(imageId) {
  if (imgCache.has(imageId)) return imgCache.get(imageId);
  const s = await getDoc(doc(db, "circles", current.id, "images", imageId));
  const url = s.exists() ? s.data().data : "";
  if (url) imgCache.set(imageId, url);
  return url;
}
async function loadImg(img) {
  try { const u = await fetchImg(img.dataset.id); if (u) { img.src = u; img.classList.remove("loading"); } } catch (e) {}
}

function renderFeed(items) {
  const feed = $("feed"); feed.innerHTML = "";
  show("noPhotos", items.length === 0);
  const groups = new Map();
  items.forEach((it) => { const k = it.date || ymd(new Date(it.addedAt || Date.now())); if (!groups.has(k)) groups.set(k, []); groups.get(k).push(it); });
  [...groups.keys()].sort().reverse().forEach((day) => {
    const list = groups.get(day);
    const sec = document.createElement("section"); sec.className = "day";
    const h = document.createElement("div"); h.className = "day-h";
    h.innerHTML = "<b></b><span></span>";
    h.querySelector("b").textContent = dayLabel(day);
    h.querySelector("span").textContent = `${list.length} ${list.length === 1 ? "photo" : "photos"}`;
    const grid = document.createElement("div"); grid.className = "grid";
    list.forEach((it) => {
      const fig = document.createElement("figure"); fig.className = "photo" + (it.id === freshId ? " fresh" : "");
      const img = document.createElement("img"); img.alt = it.caption || `Photo from ${it.addedByName || "someone"}`; img.dataset.id = it.imageId;
      if (imgCache.has(it.imageId)) img.src = imgCache.get(it.imageId); else { img.classList.add("loading"); io.observe(img); }
      const who = document.createElement("span"); who.className = "who";
      who.textContent = it.addedBy === me.uid ? "you" : firstName(it.addedByName);
      fig.append(img, who);
      if (it.caption) { const c = document.createElement("span"); c.className = "cap"; c.textContent = it.caption; fig.appendChild(c); }
      fig.addEventListener("click", () => openPhoto(it));
      grid.appendChild(fig);
    });
    sec.append(h, grid); feed.appendChild(sec);
  });
  freshId = null;
}

/* ---------- add photo ---------- */
let previewUrl = null;
$("addBtn").addEventListener("click", () => {
  $("addForm").reset(); err("addErr"); show("addPreview", false);
  if (previewUrl) { URL.revokeObjectURL(previewUrl); previewUrl = null; }
  openModal("m-add");
});
$("addFile").addEventListener("change", () => {
  const f = $("addFile").files[0]; if (previewUrl) URL.revokeObjectURL(previewUrl);
  if (f) { previewUrl = URL.createObjectURL(f); $("addPreview").src = previewUrl; show("addPreview", true); }
});
$("addForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  const f = $("addFile").files[0];
  if (!f) return err("addErr", "Pick a photo first.");
  const btn = $("addSubmit"); btn.disabled = true; btn.textContent = "Posting…"; err("addErr");
  try {
    const data = await compressImage(f);
    const imgRef = doc(collection(db, "circles", current.id, "images"));
    await setDoc(imgRef, { data, addedBy: me.uid });
    imgCache.set(imgRef.id, data);
    const entRef = doc(collection(db, "circles", current.id, "entries"));
    freshId = entRef.id;
    await setDoc(entRef, {
      imageId: imgRef.id, caption: $("addCaption").value.trim(), date: ymd(new Date()),
      addedBy: me.uid, addedByName: me.displayName || "", addedAt: Date.now()
    });
    closeModal("m-add"); window.scrollTo({ top: 0, behavior: "smooth" });
  } catch (e2) { err("addErr", "That didn't go through. Please try again."); }
  finally { btn.disabled = false; btn.textContent = "Post"; }
});

/* ---------- view / edit / remove photo ---------- */
async function openPhoto(it) {
  openEntry = it; err("photoErr");
  const mine = it.addedBy === me.uid, owner = current.ownerId === me.uid;
  $("photoImg").src = imgCache.get(it.imageId) || "";
  if (!imgCache.has(it.imageId)) fetchImg(it.imageId).then((u) => { if (openEntry === it) $("photoImg").src = u; }).catch(() => {});
  const when = new Date(it.addedAt || Date.now());
  $("photoMeta").textContent = `${mine ? "You" : firstName(it.addedByName)} · ${dayLabel(it.date)} at ${when.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}`;
  show("photoCapField", mine); show("photoSave", mine);
  $("photoCaption").value = it.caption || "";
  $("photoCapRead").textContent = mine ? "" : (it.caption || "");
  show("photoCapRead", !mine && !!it.caption);
  show("photoDelete", mine || owner);
  openModal("m-photo");
}
$("photoForm").addEventListener("submit", async (e) => {
  e.preventDefault(); if (!openEntry) return;
  const next = $("photoCaption").value.trim();
  if (next === (openEntry.caption || "")) return closeModal("m-photo");
  try { await updateDoc(doc(db, "circles", current.id, "entries", openEntry.id), { caption: next }); closeModal("m-photo"); }
  catch (e2) { err("photoErr", "Couldn't save that. Please try again."); }
});
$("photoDelete").addEventListener("click", async () => {
  const it = openEntry; closeModal("m-photo");
  if (!(await confirmBox("Remove this photo?", "It'll disappear for everyone in the circle.", "Remove"))) return;
  try {
    await deleteDoc(doc(db, "circles", current.id, "entries", it.id));
    await deleteDoc(doc(db, "circles", current.id, "images", it.imageId)).catch(() => {});
    imgCache.delete(it.imageId); toast("Photo removed");
  } catch (e2) { toast("Couldn't remove that photo."); }
});

/* ---------- invite ---------- */
function inviteUrl() { return `${location.origin}${location.pathname}?join=${current.id}`; }
function openInvite() {
  if (!current) return;
  if (current.members.length >= MAX_MEMBERS) { toast(`This circle is full (${MAX_MEMBERS} people).`); return; }
  $("inviteLink").value = inviteUrl();
  show("shareInvite", !!navigator.share);
  openModal("m-invite");
}
$("inviteBtn").addEventListener("click", openInvite);
$("copyInvite").addEventListener("click", async () => {
  try { await navigator.clipboard.writeText($("inviteLink").value); toast("Invite link copied"); }
  catch (e) { $("inviteLink").select(); document.execCommand("copy"); toast("Invite link copied"); }
});
$("shareInvite").addEventListener("click", () => {
  navigator.share({ title: `Join ${current.name} on Dayframe`, text: `Join my circle "${current.name}" on Dayframe`, url: $("inviteLink").value }).catch(() => {});
});

/* ---------- join ---------- */
function clearJoinParam() {
  pendingJoin = null;
  history.replaceState(null, "", location.pathname + location.hash);
}
function showJoinSignedOut() {
  view("v-join");
  $("joinEmoji").textContent = "📸"; $("joinTitle").textContent = "You're invited";
  $("joinText").textContent = "Someone invited you to their private circle on Dayframe. Sign in with Google to see it and join.";
  show("joinSignin", true); show("joinBtn", false); show("joinSkip", false);
}
async function showJoin(id) {
  view("v-join"); show("joinSignin", false); show("joinBtn", false); show("joinSkip", true);
  $("joinTitle").textContent = "Checking your invite…"; $("joinText").textContent = "";
  try {
    const s = await getDoc(doc(db, "circles", id));
    if (!s.exists()) { $("joinTitle").textContent = "This invite doesn't work"; $("joinText").textContent = "The circle may have been deleted. Ask for a new link."; return; }
    const c = s.data();
    if (c.members.includes(me.uid)) { clearJoinParam(); return go(`#c/${id}`); }
    $("joinEmoji").textContent = c.emoji || "📸";
    $("joinTitle").textContent = `Join ${c.name}?`;
    const owner = (c.memberNames || {})[c.ownerId];
    if (c.members.length >= MAX_MEMBERS) { $("joinText").textContent = `This circle is full (${MAX_MEMBERS} people).`; return; }
    $("joinText").textContent = `${firstName(owner && owner.n)} invited you. ${c.members.length} ${c.members.length === 1 ? "person is" : "people are"} in it so far, and they'll see the photos you post here.`;
    show("joinBtn", true);
    $("joinBtn").onclick = async () => {
      $("joinBtn").disabled = true;
      try {
        await updateDoc(doc(db, "circles", id), {
          members: arrayUnion(me.uid),
          [`memberNames.${me.uid}`]: { n: me.displayName || "", p: me.photoURL || "" }
        });
        clearJoinParam(); toast(`You joined ${c.name}`); go(`#c/${id}`);
      } catch (e) { toast("Couldn't join. The circle may be full."); }
      finally { $("joinBtn").disabled = false; }
    };
  } catch (e) { $("joinTitle").textContent = "This invite doesn't work"; $("joinText").textContent = "Ask for a new link."; }
}
$("joinSkip").addEventListener("click", () => { clearJoinParam(); go("#"); route(); });

/* ---------- circle settings ---------- */
$("settingsBtn").addEventListener("click", () => { renderSettings(); err("setErr"); openModal("m-settings"); });
function renderSettings() {
  if (!current) return;
  const owner = current.ownerId === me.uid;
  show("renameWrap", owner); $("renameInput").value = current.name;
  show("leaveBtn", !owner); show("deleteCircleBtn", owner);
  $("memberCount").textContent = `Members (${current.members.length} of ${MAX_MEMBERS})`;
  const ul = $("memberList"); ul.innerHTML = "";
  current.members.forEach((uid) => {
    const info = (current.memberNames || {})[uid] || {};
    const li = document.createElement("li");
    li.appendChild(faceEl(info));
    const name = document.createElement("span"); name.textContent = uid === me.uid ? `${info.n || "You"} (you)` : (info.n || "Member");
    li.appendChild(name);
    if (uid === current.ownerId) { const t = document.createElement("span"); t.className = "tag"; t.textContent = "started it"; li.appendChild(t); }
    if (owner && uid !== me.uid) {
      const rm = document.createElement("button"); rm.type = "button"; rm.className = "link-btn danger"; rm.textContent = "Remove";
      rm.addEventListener("click", async () => {
        if (!(await confirmBox(`Remove ${firstName(info.n)}?`, "They'll lose access to this circle. Photos they've already posted stay.", "Remove"))) return;
        try { await updateDoc(doc(db, "circles", current.id), { members: arrayRemove(uid), [`memberNames.${uid}`]: deleteField() }); toast("Removed"); }
        catch (e) { toast("Couldn't remove them."); }
      });
      li.appendChild(rm);
    }
    ul.appendChild(li);
  });
}
$("renameSave").addEventListener("click", async () => {
  const name = $("renameInput").value.trim(); if (!name || name === current.name) return;
  try { await updateDoc(doc(db, "circles", current.id), { name }); toast("Name saved"); } catch (e) { err("setErr", "Couldn't rename it."); }
});
$("leaveBtn").addEventListener("click", async () => {
  closeModal("m-settings");
  if (!(await confirmBox(`Leave ${current.name}?`, "You won't see this circle anymore. Photos you've posted stay unless you remove them first.", "Leave"))) return;
  const id = current.id;
  try {
    if (unsubFeed) { unsubFeed(); unsubFeed = null; }
    if (unsubCircle) { unsubCircle(); unsubCircle = null; }
    await updateDoc(doc(db, "circles", id), { members: arrayRemove(me.uid), [`memberNames.${me.uid}`]: deleteField() });
    toast("You left the circle"); go("#");
  } catch (e) { toast("Couldn't leave. Please try again."); openCircle(id); }
});
async function deleteCircleData(id) {
  for (const sub of ["entries", "images"]) {
    const snap = await getDocs(collection(db, "circles", id, sub));
    for (let i = 0; i < snap.docs.length; i += 400) {
      const b = writeBatch(db); snap.docs.slice(i, i + 400).forEach((d) => b.delete(d.ref)); await b.commit();
    }
  }
  await deleteDoc(doc(db, "circles", id));
}
$("deleteCircleBtn").addEventListener("click", async () => {
  closeModal("m-settings");
  if (!(await confirmBox(`Delete ${current.name}?`, "This deletes the circle and every photo in it, for everyone. It can't be undone.", "Delete"))) return;
  const id = current.id;
  try {
    if (unsubFeed) { unsubFeed(); unsubFeed = null; }
    if (unsubCircle) { unsubCircle(); unsubCircle = null; }
    await deleteCircleData(id); toast("Circle deleted"); go("#");
  } catch (e) { toast("Couldn't delete everything. Please try again."); }
});

/* ---------- account ---------- */
$("meBtn").addEventListener("click", () => {
  $("meName").textContent = me.displayName || "Your account"; $("meEmail").textContent = me.email || ""; err("meErr");
  openModal("m-me");
});
$("signOutBtn").addEventListener("click", async () => { closeModal("m-me"); location.hash = ""; await signOut(auth); });
$("deleteMeBtn").addEventListener("click", async () => {
  closeModal("m-me");
  if (!(await confirmBox("Delete your account?", "This removes every photo you've posted, takes you out of every circle, and deletes circles you started along with everyone's photos in them. It can't be undone.", "Delete everything"))) return;
  toast("Deleting your account…");
  try {
    stopAll();
    const mine = await getDocs(query(collection(db, "circles"), where("members", "array-contains", me.uid)));
    for (const c of mine.docs) {
      if (c.data().ownerId === me.uid) { await deleteCircleData(c.id); continue; }
      for (const sub of ["entries", "images"]) {
        const s = await getDocs(query(collection(db, "circles", c.id, sub), where("addedBy", "==", me.uid)));
        for (const d of s.docs) await deleteDoc(d.ref);
      }
      await updateDoc(c.ref, { members: arrayRemove(me.uid), [`memberNames.${me.uid}`]: deleteField() });
    }
    try { await deleteUser(auth.currentUser); }
    catch (e) {
      if (e.code === "auth/requires-recent-login") { await reauthenticateWithPopup(auth.currentUser, provider); await deleteUser(auth.currentUser); }
      else throw e;
    }
    location.hash = ""; toast("Your account and photos are deleted");
  } catch (e) {
    toast("Something went wrong. Some data may remain; please try again.");
    if (auth.currentUser) watchCircles();
  }
});
