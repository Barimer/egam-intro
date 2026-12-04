(() => {
  'use strict';

  const app = document.getElementById('app');
  const notice = document.getElementById('notice');
  const params = new URLSearchParams(location.search);
  const demo = params.get('demo') === '1';
  const demoRole = ['leader', 'member', 'mafia'].includes(params.get('role')) ? params.get('role') : 'random';
  const storagePrefix = demo ? `egam-intro-demo-${demoRole}-` : 'egam-intro-';
  const registrationKey = storagePrefix + 'registration';
  const registrationFields = ['name', 'token', 'room', 'reset-version'];
  const topics = [
    ['공룡', '이'], ['해외가수', '가'], ['남아메리카 나라', '가'], ['철학자', '가'],
    ['해외기업', '이'], ['포켓몬', '이'], ['교양과목', '이'], ['노래의 제목', '이'],
  ];
  const gameUrl = 'https://room-escape-egam.vercel.app/';
  const config = window.EGAM_CONFIG || {};
  const configured = /^https:\/\/[a-z0-9-]+\.supabase\.co\/?$/i.test(config.supabaseUrl || '') &&
    Boolean(config.supabasePublishableKey) && !/^sb_secret_/i.test(config.supabasePublishableKey);
  // 이전 버전에서 사용한 참가 정보를 이 브라우저에 이어받습니다.
  if (!demo) {
    try {
      if (!localStorage.getItem(registrationKey)) {
        const source = sessionStorage.getItem(storagePrefix + 'token') && sessionStorage.getItem(storagePrefix + 'name')
          ? sessionStorage : localStorage;
        if (source.getItem(storagePrefix + 'token') && source.getItem(storagePrefix + 'name')) {
          const registration = {};
          for (const key of registrationFields) {
            const value = source.getItem(storagePrefix + key);
            if (value !== null) registration[key] = value;
          }
          localStorage.setItem(registrationKey, JSON.stringify(registration));
        }
      }
      for (const key of registrationFields) {
        localStorage.removeItem(storagePrefix + key);
        sessionStorage.removeItem(storagePrefix + key);
      }
    } catch { /* 저장 공간을 쓸 수 없다면 입력 시 안내합니다. */ }
  }
  const state = {
    screen: 'loading', name: read('name') || '', nameDraft: read('name') || '', token: read('token') || '',
    resetVersion: Number(read('reset-version') || 0),
    roomId: Number(read('room')) || null, rooms: null, room: null, teamDraft: '',
    busy: false, error: '', connectionError: false, confirmLeave: false,
  };
  let noticeTimer;
  let polling = false;
  let refreshPending = false;
  let participantAction = 0;

  function readRegistration() {
    try { return JSON.parse(localStorage.getItem(registrationKey)) || {}; } catch { return {}; }
  }
  function writeRegistration(registration) {
    try { localStorage.setItem(registrationKey, JSON.stringify(registration)); return true; } catch { return false; }
  }
  function read(key) {
    if (!demo) return readRegistration()[key] ?? null;
    try { return localStorage.getItem(storagePrefix + key); } catch { return null; }
  }
  function write(key, value) {
    if (demo) {
      try { localStorage.setItem(storagePrefix + key, String(value)); return true; } catch { return false; }
    }
    const registration = readRegistration();
    if (registration.token !== state.token) return false;
    if (registration[key] === String(value)) return true;
    registration[key] = String(value);
    return writeRegistration(registration);
  }
  function remove(key) {
    if (demo) {
      try { localStorage.removeItem(storagePrefix + key); } catch { /* 브라우저 저장소를 사용할 수 없음 */ }
      return;
    }
    const registration = readRegistration();
    if (registration.token !== state.token || !(key in registration)) return;
    delete registration[key];
    writeRegistration(registration);
  }
  function escapeHtml(value) {
    return String(value ?? '').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);
  }
  function makeToken() {
    const bytes = new Uint8Array(32);
    crypto.getRandomValues(bytes);
    return Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
  }
  function showNotice(message) {
    clearTimeout(noticeTimer);
    notice.textContent = message;
    notice.hidden = false;
    noticeTimer = setTimeout(() => { notice.hidden = true; }, 4200);
  }
  function errorMessage(error) {
    const message = String(error?.message || error);
    if (message.includes('room_full')) return '이미 4명이 모인 방입니다. 안내받은 방을 다시 확인해 주세요.';
    if (message.includes('already_in_room')) return '이미 입장한 방이 있습니다. 해당 방을 불러옵니다.';
    if (message.includes('invalid_name')) return '이름은 1~20자로 입력해 주세요.';
    if (message.includes('invalid_team_name')) return '팀명은 1~30자로 입력해 주세요.';
    if (message.includes('leader_only')) return '팀장만 팀명을 정할 수 있습니다.';
    if (message.includes('not_configured')) return '아직 공유 데이터베이스 설정이 완료되지 않았습니다.';
    return '연결이 원활하지 않습니다. 잠시 후 다시 시도해 주세요.';
  }

  async function rpc(name, body = {}) {
    if (demo) return demoRpc(name, body);
    if (!configured) throw new Error('not_configured');
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 10000);
    try {
      const response = await fetch(`${config.supabaseUrl.replace(/\/$/, '')}/rest/v1/rpc/${name}`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json', apikey: config.supabasePublishableKey,
          Authorization: `Bearer ${config.supabasePublishableKey}`,
        },
        body: JSON.stringify(body), signal: controller.signal, cache: 'no-store',
      });
      const result = await response.json().catch(() => null);
      if (!response.ok) throw new Error(result?.message || 'request_failed');
      return result;
    } finally { clearTimeout(timeout); }
  }

  // 브라우저 한 곳에서만 쓰는 명시적인 미리보기. 실제 입장 정보와 분리되어 있습니다.
  function demoRpc(name, args) {
    const demoKey = 'data';
    let data;
    try { data = JSON.parse(read(demoKey)) || {}; } catch { data = {}; }
    data.rooms ||= Array.from({ length: 8 }, (_, index) => ({ id: index + 1, members: [], team_name: null }));
    const save = () => write(demoKey, JSON.stringify(data));
    const me = () => data.rooms.find(room => room.members.some(member => member.token === state.token));
    const snapshot = room => {
      const mine = room?.members.find(member => member.token === state.token);
      if (!mine) return { member: false };
      return { member: true, id: room.id, reset_version: 0, ready: room.members.length === 4, team_name: room.team_name,
        role: room.members.length === 4 ? mine.role : null,
        missions: room.members.length === 4 && mine.role === 'mafia' ? (room.missions || []) : undefined,
        members: room.members.map(member => ({ name: member.name, is_me: member.token === state.token })) };
    };
    const room = data.rooms.find(item => item.id === Number(args.p_room_id));
    if (name === 'egam_intro_list_rooms') return data.rooms.map(item => ({ id: item.id, reset_version: 0, count: item.members.length, ready: item.members.length === 4 }));
    if (name === 'egam_intro_my_room') return me()?.id || null;
    if (name === 'egam_intro_room_state') return snapshot(room);
    if (name === 'egam_intro_join_room') {
      if (me() && me().id !== room.id) throw new Error('already_in_room');
      if (!me()) {
        if (room.members.length >= 4) throw new Error('room_full');
        room.members.push({ token: state.token, name: args.p_name });
      }
      save();
      return snapshot(room);
    }
    if (name === 'egam_intro_leave_room') {
      room.members = room.members.filter(member => member.token !== state.token);
      room.members.forEach(member => { member.role = null; });
      room.team_name = null;
      save();
      return true;
    }
    if (name === 'egam_demo_add') {
      if (!room || room.members.length >= 4) return snapshot(room);
      room.members.push({ token: `preview-${room.members.length}`, name: `참가자 ${room.members.length + 1}` });
      if (room.members.length === 4) {
        const roles = ['leader', 'member', 'member', 'mafia'];
        for (let i = roles.length - 1; i > 0; i--) {
          const j = Math.floor(Math.random() * (i + 1));
          [roles[i], roles[j]] = [roles[j], roles[i]];
        }
        const forced = params.get('role');
        if (['leader', 'member', 'mafia'].includes(forced)) {
          const myIndex = room.members.findIndex(member => member.token === state.token);
          const forcedIndex = roles.indexOf(forced);
          [roles[myIndex], roles[forcedIndex]] = [roles[forcedIndex], roles[myIndex]];
        }
        room.members.forEach((member, index) => { member.role = roles[index]; });
      }
      save();
      return snapshot(room);
    }
    if (name === 'egam_intro_set_team_name') {
      if (room.members.find(member => member.token === state.token)?.role !== 'leader') throw new Error('leader_only');
      room.team_name = args.p_team_name;
      save();
      return snapshot(room);
    }
    throw new Error('unknown_request');
  }

  function setRoom(room) {
    if (!room?.member) {
      if (state.roomId) showNotice('입장 정보가 취소되었거나 방이 초기화되었습니다. 방을 다시 선택해 주세요.');
      state.room = null;
      state.roomId = null;
      remove('room');
      state.screen = 'rooms';
      return;
    }
    if (state.room?.ready && !room.ready) {
      state.teamDraft = '';
      state.confirmLeave = false;
      showNotice('참가자가 입장을 취소해 다시 대기합니다. 네 명이 모이면 역할이 새로 배정됩니다.');
    }
    state.room = room;
    state.roomId = room.id;
    write('room', room.id);
    if (room.ready) {
      if (!['envelope', 'letter', 'follow-leader'].includes(state.screen)) state.screen = 'envelope';
    } else {
      state.screen = 'waiting';
    }
  }

  function resetRegistrationState() {
    participantAction++;
    Object.assign(state, { name: '', nameDraft: '', token: '', roomId: null, room: null, rooms: null,
      teamDraft: '', resetVersion: 0, confirmLeave: false, busy: false, connectionError: false });
    navigate('name');
    showNotice('모든 방이 초기화되었습니다. 이름을 다시 입력해 주세요.');
  }

  function syncRegistration() {
    if (demo) return;
    const registration = readRegistration();
    if (!registration.name || !registration.token) {
      if (state.name || state.token) resetRegistrationState();
      return;
    }
    const version = Number(registration['reset-version'] || 0);
    if (registration.token === state.token && registration.name === state.name && version === state.resetVersion) return;
    participantAction++;
    Object.assign(state, { name: registration.name, nameDraft: registration.name, token: registration.token,
      resetVersion: version, roomId: Number(registration.room) || null, room: null, rooms: null,
      teamDraft: '', confirmLeave: false, busy: false, connectionError: false });
    navigate('loading');
    refresh();
  }

  function clearRegistration() {
    if (demo) {
      for (const key of registrationFields) remove(key);
    } else {
      const registration = readRegistration();
      // 다른 탭이 이미 새로 등록했다면 그 정보를 지우지 않습니다.
      if (registration.token && registration.token !== state.token) {
        syncRegistration();
        return;
      }
      try {
        localStorage.removeItem(registrationKey);
        for (const key of registrationFields) {
          localStorage.removeItem(storagePrefix + key);
          sessionStorage.removeItem(storagePrefix + key);
        }
      } catch { /* 저장 공간을 사용할 수 없음 */ }
    }
    resetRegistrationState();
  }

  function sameRound(version) {
    if (!Number.isInteger(version)) throw new Error('invalid_reset_version');
    if (version === state.resetVersion) return true;
    clearRegistration();
    return false;
  }

  async function refresh() {
    if (polling) { refreshPending = true; return; }
    if (state.busy || !state.name || (!configured && !demo)) return;
    const action = participantAction;
    polling = true;
    try {
      const previousScreen = state.screen;
      const previous = JSON.stringify([state.screen, state.rooms, state.room, state.connectionError]);
      const token = state.token;
      const roomId = state.roomId || await rpc('egam_intro_my_room', { p_token: token });
      if (action !== participantAction) return;
      const room = roomId && await rpc('egam_intro_room_state', { p_room_id: roomId, p_token: token });
      if (action !== participantAction) return;
      if (room?.member) {
        if (!sameRound(room.reset_version)) return;
        setRoom(room);
      } else {
        const rooms = await rpc('egam_intro_list_rooms');
        if (action !== participantAction || !sameRound(rooms[0]?.reset_version)) return;
        if (state.roomId) setRoom({ member: false });
        state.rooms = rooms;
        state.screen = 'rooms';
      }
      state.connectionError = false;
      if (JSON.stringify([state.screen, state.rooms, state.room, state.connectionError]) !== previous) {
        render();
        if (state.screen !== previousScreen) {
          window.scrollTo({ top: 0, behavior: 'auto' });
          app.focus({ preventScroll: true });
        }
      }
    } catch {
      if (action === participantAction && !state.connectionError) { state.connectionError = true; render(); }
    } finally {
      polling = false;
      if (refreshPending) { refreshPending = false; refresh(); }
    }
  }

  function label(id) { return String(id).padStart(2, '0'); }
  function errorMarkup() { return state.error ? `<p class="field-error" role="alert">${escapeHtml(state.error)}</p>` : ''; }
  function mafiaMissionList() {
    const missions = Array.isArray(state.room?.missions) ? state.room.missions : [];
    if (!missions.length) return '<div class="mission-blank" aria-label="미션을 적을 빈 공간"></div>';
    const highlights = Array.isArray(state.room?.mission_highlights) ? state.room.mission_highlights : [];
    const items = missions.map((mission, index) => {
      const highlight = highlights[index];
      if (typeof mission !== 'string' || typeof highlight !== 'string' || !highlight || !mission.endsWith(highlight)) {
        return `<li>${escapeHtml(mission)}</li>`;
      }
      const text = mission.slice(0, -highlight.length);
      return `<li>${escapeHtml(text)}<strong class="mission-highlight">${escapeHtml(highlight)}</strong></li>`;
    });
    return `<ul class="mission-list">${items.join('')}</ul>`;
  }
  function configMarkup() {
    if (configured || demo) return '';
    return `<div class="config-alert"><strong>공유 방 설정이 필요합니다</strong>여러 기기에서 함께 사용하려면 운영자가 먼저 데이터베이스를 연결해야 합니다. 저장소의 README를 확인해 주세요. <a href="?demo=1">이 기기에서 화면 미리보기</a></div>`;
  }
  function connectionMarkup() {
    return state.connectionError ? '<div class="config-alert" role="status">연결을 확인하고 있습니다. 연결이 복구되면 자동으로 다시 불러옵니다.</div>' : '';
  }
  function nameScreen() {
    return `<section class="screen entry-screen">
      <div class="eyebrow">A MOST CURIOUS INVITATION</div>
      <h1 class="hero-title">The Secret <em>Invitation</em></h1>
      <p class="hero-copy">오늘, 당신에게 비밀스러운 초대장이 도착했습니다.<br>이야기를 시작할 준비가 되셨나요?</p>
      <div class="hero-art"><img src="assets/sherlock.svg" alt="" width="240" height="180"></div>
      <form id="name-form" class="entry-card">
        <div class="card-heading"><span>✳</span><span class="tiny-label">GUEST REGISTER</span></div>
        <label for="guest-name">본인의 이름을 적어주세요</label>
        <p>입력하신 이름으로 팀원들을 만나게 됩니다.</p>
        <input class="text-input" id="guest-name" name="name" autocomplete="name" maxlength="20" placeholder="이름을 입력해 주세요" value="${escapeHtml(state.nameDraft)}" required>
        ${errorMarkup()}
        <button class="primary" type="submit" ${state.busy ? 'disabled' : ''}>초대장 확인하기</button>
      </form>
      <p class="hint">이름을 입력하면 안내받은 방을 선택할 수 있습니다.</p>
    </section>`;
  }
  function roomsScreen() {
    const rooms = state.rooms || Array.from({ length: 8 }, (_, index) => ({ id: index + 1, count: 0 }));
    const ready = (configured || demo) && state.rooms && !state.busy;
    return `<section class="screen">
      <div class="page-heading"><div class="eyebrow">THE MEETING ROOMS</div><h1>어느 방으로<br>안내받으셨나요?</h1>
      <p>사전에 공지받은 방을 선택해 주세요.<br>한 방에는 네 명까지 입장할 수 있습니다.</p>
      <div class="name-chip">초대받은 사람 · ${escapeHtml(state.name)}</div></div>
      ${configMarkup()}${connectionMarkup()}
      <div class="section-row"><h2>방 선택하기</h2><span class="section-kicker">8 ROOMS · 4 GUESTS</span></div>
      <div class="room-grid">${rooms.map(room => `<button class="room-card" type="button" data-join="${room.id}" ${!ready || room.count >= 4 ? 'disabled' : ''} aria-label="${room.id}번 방, ${room.count}명 입장, ${room.count >= 4 ? '입장 마감' : '입장 가능'}">
        <span class="room-number">ROOM ${label(room.id)}</span><span class="room-title">${room.id}번 방</span>
        <span class="room-foot"><span>${room.count >= 4 ? '입장 마감' : '입장하기'}</span><span class="room-count">${room.count} / 4</span></span>
      </button>`).join('')}</div>
      <p class="room-bottom">방에 들어간 뒤에는 다른 참가자들이 올 때까지 잠시 기다려 주세요.</p>
    </section>`;
  }
  function waitingScreen() {
    const members = state.room?.members || [];
    return `<section class="screen">
      <div class="page-heading"><div class="eyebrow">THE GUESTS ARE GATHERING</div><h1>반가워요,<br>${escapeHtml(state.name)} 님.</h1><p>초대받은 사람들이 하나둘 도착하고 있습니다.<br>네 명이 모두 모이면 비밀 편지가 도착해요.</p></div>
      ${connectionMarkup()}
      <div class="panel waiting-panel"><div class="waiting-top"><div><span class="section-kicker">THE WAITING ROOM</span><strong>${state.roomId}번 방</strong></div><span class="waiting-count">${members.length} / 4</span></div>
        <div class="progress-track" aria-label="참가자 ${members.length}명 중 4명"><div class="progress-bar" style="width:${members.length * 25}%"></div></div>
        <ul class="roster">${Array.from({ length: 4 }, (_, index) => {
          const member = members[index];
          return member ? `<li><span class="roster-icon">✳</span><span class="roster-name">${escapeHtml(member.name)}</span>${member.is_me ? '<span class="roster-me">나</span>' : ''}</li>` : '<li class="empty"><span class="roster-icon">✧</span><span class="roster-name">초대받은 사람을 기다리는 중</span></li>';
        }).join('')}</ul>
        <p class="waiting-message"><span class="loading-ring" aria-hidden="true"></span>${state.room ? '다른 참가자를 기다리고 있어요' : '방 정보를 불러오는 중이에요'}</p>
      </div>
      <div class="waiting-actions"><button class="quiet-button" data-action="leave" type="button" ${state.busy || !state.room ? 'disabled' : ''}>입장 취소</button>${demo ? '<button class="quiet-button" data-action="demo-add" type="button">테스트 참가자 추가</button>' : ''}</div>
    </section>`;
  }
  function envelopeScreen() {
    return `<section class="screen envelope-screen"><div class="eyebrow">A LETTER FOR YOU</div><h1>비밀 편지가 도착했어요</h1>
      <p>${state.roomId}번 방의 네 명이 모두 모였습니다.<br>당신에게만 전해지는 이야기를 확인해 보세요.</p>
      <button class="envelope-button" data-action="open-letter" type="button" aria-label="비밀 편지 열기"><span class="envelope" aria-hidden="true"><span class="wax-seal">✳</span></span></button>
      <p class="envelope-instruction">편지를 클릭해 열어주세요</p><p class="hint">이 편지는 당신만을 위한 것입니다.</p>${connectionMarkup()}
      <div class="waiting-actions"><button class="quiet-button" data-action="leave" type="button">입장 취소</button></div>
    </section>`;
  }
  function letterScreen() {
    const room = state.room;
    if (!room) return '';
    const role = room.role;
    const roleLabel = { leader: '팀장', member: '팀원', mafia: '마피아' }[role] || '참가자';
    const topic = topics[room.id - 1];
    let content = '';
    if (role === 'leader') content = `<p>게임에 참가해주셔서 감사합니다. 당신은 <strong>팀장</strong>으로서 팀을 이끌어야 합니다.</p><p>먼저 팀명을 정해주세요. 당신이 가장 좋아하는 <strong>${topic[0]}</strong>${topic[1]} 팀명입니다.</p>`;
    if (role === 'member') content = '<p>당신의 능력을 활용해 팀장을 도와 팀을 우승으로 이끌어주세요.</p>';
    if (role === 'mafia') content = `<p>당신은 <strong>마피아</strong> 입니다. 당신은 팀원들 몰래 다음 아래의 미션들을 수행해야 합니다. 많은 미션을 수행할수록 상품을 받을 확률이 올라갑니다. 행운을 빕니다.</p><div class="letter-stamp">YOUR SECRET MISSIONS</div>${mafiaMissionList()}`;
    const after = room.team_name
      ? role === 'leader'
        ? `<h2>팀명이 정해졌습니다</h2><p>우리의 팀명은 <span class="team-name">${escapeHtml(room.team_name)}</span>입니다. 모두 준비되었다면 게임을 시작해 주세요.</p><a class="primary" href="${gameUrl}">게임시작</a>`
        : `<h2>팀명이 정해졌습니다</h2><p>우리의 팀명은 <span class="team-name">${escapeHtml(room.team_name)}</span>입니다. 팀장과 함께 게임을 진행해 주세요.</p>${role === 'mafia' ? '<p class="mafia-hint">게임시작을 누르면 마피아 미션들을 계속 확인할 수 있습니다.</p>' : ''}<button class="primary" type="button" data-action="follow-leader">게임시작</button>`
      : role === 'leader'
        ? `<h2>우리 팀의 이름을 정해주세요</h2><p>가장 좋아하는 ${topic[0]}${topic[1]} 무엇인가요? 입력한 팀명은 팀원들에게도 보입니다.</p><form class="team-form" id="team-form"><label for="team-name">팀명</label><input class="text-input" id="team-name" name="teamName" maxlength="30" placeholder="팀명을 입력해 주세요" value="${escapeHtml(state.teamDraft)}" required>${errorMarkup()}<button class="primary" type="submit" ${state.busy ? 'disabled' : ''}>팀명 정하기</button></form>`
        : '<h2>팀장이 팀명을 정하고 있어요</h2><p>팀명이 정해지면 이곳에서 확인할 수 있습니다. 잠시만 기다려 주세요.</p><div class="waiting-message"><span class="loading-ring" aria-hidden="true"></span>팀명을 기다리는 중</div>';
    return `<section class="screen letter-screen"><div class="letter-meta"><span>CONFIDENTIAL / ROOM ${label(room.id)}</span><span>FOR YOUR EYES ONLY</span></div>
      <article class="letter"><div class="letter-stamp">A PRIVATE LETTER</div><h1>당신은 ${roleLabel}입니다.</h1><div class="letter-divider"></div>${content}<p class="letter-sign">Yours sincerely, E.GAM</p></article>
      <p class="hint">당신의 역할은 다른 사람에게 보여주지 마세요.</p>
      ${connectionMarkup()}<div class="panel after-letter">${after}</div>
      <div class="waiting-actions"><button class="quiet-button" data-action="leave" type="button">입장 취소</button></div>
    </section>`;
  }
  function followLeaderScreen() {
    const mafiaPanel = state.room?.role === 'mafia'
      ? `<section class="panel mafia-missions" aria-labelledby="mafia-missions-title"><div class="section-kicker">YOUR SECRET MISSIONS</div><h2 id="mafia-missions-title">마피아 미션</h2>${mafiaMissionList()}</section>`
      : '<div class="hero-art"><img src="assets/sherlock.svg" alt="" width="240" height="180"></div>';
    return `<section class="screen envelope-screen"><div class="eyebrow">THE GAME IS AFOOT</div>
      <h1>팀장의 핸드폰으로 같이 진행해주세요</h1>
      <p>팀원들과 함께 단서를 살펴보고<br>사건의 비밀을 풀어보세요.</p>
      ${mafiaPanel}
      ${connectionMarkup()}
      <div class="waiting-actions"><button class="quiet-button" data-action="back-to-letter" type="button">편지 다시 보기</button><button class="quiet-button" data-action="leave" type="button">입장 취소</button></div>
    </section>`;
  }
  function render() {
    const screens = { name: nameScreen, rooms: roomsScreen, waiting: waitingScreen, envelope: envelopeScreen, letter: letterScreen, 'follow-leader': followLeaderScreen };
    app.innerHTML = screens[state.screen] ? screens[state.screen]() : '<div class="initial-loading"><span class="loading-ring" aria-hidden="true"></span><p>초대장을 준비하고 있습니다</p></div>' + connectionMarkup();
    if (state.confirmLeave) {
      app.insertAdjacentHTML('beforeend', `<div class="dialog-backdrop"><div class="confirm-dialog" role="dialog" aria-modal="true" aria-labelledby="cancel-title" aria-describedby="cancel-description"><h2 id="cancel-title">입장을 취소할까요?</h2><p id="cancel-description">이미 네 명이 모였습니다. 취소하면 이 방의 역할과 팀명이 초기화되고, 다른 참가자들은 다시 대기합니다.</p><div class="dialog-actions"><button class="secondary" type="button" data-action="keep-room">계속 참여하기</button><button class="primary" type="button" data-action="confirm-leave" ${state.busy ? 'disabled' : ''}>입장 취소하기</button></div></div></div>`);
      app.querySelector('[data-action="keep-room"]')?.focus({ preventScroll: true });
    }
    app.setAttribute('aria-busy', state.screen === 'loading' ? 'true' : 'false');
  }

  function navigate(screen) {
    state.screen = screen;
    state.error = '';
    render();
    window.scrollTo({ top: 0, behavior: 'auto' });
    if (adminOverlay.hidden) app.focus({ preventScroll: true });
  }

  async function participantRequest(work) {
    const action = ++participantAction;
    const current = () => action === participantAction;
    state.busy = true; state.error = ''; render();
    try { await work(current); }
    catch (error) {
      if (!current()) return;
      if (error.message === 'registration_reset') { clearRegistration(); return; }
      if (state.screen === 'name' || state.screen === 'letter') state.error = errorMessage(error);
      else showNotice(errorMessage(error));
    } finally {
      if (current()) { state.busy = false; render(); await refresh(); }
    }
  }

  function leaveRoom() {
    return participantRequest(async current => {
      await rpc('egam_intro_leave_room', { p_room_id: state.roomId, p_token: state.token });
      if (!current()) return;
      state.room = null; state.roomId = null; state.rooms = null; state.confirmLeave = false;
      state.teamDraft = ''; remove('room'); navigate('rooms');
      showNotice('방 입장을 취소했습니다. 안내받은 방을 다시 선택해 주세요.');
    });
  }

  app.addEventListener('input', event => {
    if (event.target.id === 'guest-name') state.nameDraft = event.target.value;
    if (event.target.id === 'team-name') state.teamDraft = event.target.value;
  });
  app.addEventListener('submit', async event => {
    event.preventDefault();
    if (state.busy) return;
    if (event.target.id === 'name-form') {
      const name = state.nameDraft.trim();
      if (!name || Array.from(name).length > 20 || /[\u0000-\u001f\u007f]/.test(name)) {
        state.error = '이름은 1~20자로 입력해 주세요.'; render(); return;
      }
      await participantRequest(async current => {
        const rooms = await rpc('egam_intro_list_rooms');
        if (!current()) return;
        const version = rooms[0]?.reset_version;
        if (!Number.isInteger(version)) throw new Error('invalid_reset_version');
        let token;
        try { token = makeToken(); } catch { state.error = '안전한 연결(HTTPS)에서 다시 열어 주세요.'; return; }
        const saved = demo
          ? write('reset-version', version) && write('token', token) && write('name', name)
          : writeRegistration({ name, token, 'reset-version': String(version) });
        if (!saved) {
          state.error = '이 브라우저에서 저장 공간을 사용할 수 없습니다. 브라우저 설정을 확인해 주세요.'; return;
        }
        Object.assign(state, { name, token, rooms, resetVersion: version, connectionError: false });
        navigate('rooms');
      });
      return;
    }
    if (event.target.id === 'team-form') {
      const teamName = state.teamDraft.trim();
      if (!teamName || Array.from(teamName).length > 30 || /[\u0000-\u001f\u007f]/.test(teamName)) {
        state.error = '팀명은 1~30자로 입력해 주세요.'; render(); return;
      }
      await participantRequest(async current => {
        const room = await rpc('egam_intro_set_team_name', { p_room_id: state.roomId, p_token: state.token, p_team_name: teamName });
        if (!current() || !sameRound(room.reset_version)) return;
        setRoom(room);
        showNotice('팀명이 정해졌습니다. 이제 게임을 시작할 수 있어요.');
      });
    }
  });
  app.addEventListener('click', async event => {
    const button = event.target.closest('button');
    if (!button || button.disabled || state.busy) return;
    if (button.dataset.join) {
      const roomId = Number(button.dataset.join);
      await participantRequest(async current => {
        const result = await rpc('egam_intro_join_room', { p_room_id: roomId, p_token: state.token, p_name: state.name, p_reset_version: state.resetVersion });
        if (!current() || !sameRound(result.reset_version)) return;
        setRoom(result); navigate(state.screen);
      });
      return;
    }
    if (button.dataset.action === 'open-letter') { navigate('letter'); return; }
    if (button.dataset.action === 'follow-leader') { navigate('follow-leader'); return; }
    if (button.dataset.action === 'back-to-letter') { navigate('letter'); return; }
    if (button.dataset.action === 'leave') {
      if (state.room?.ready) { state.confirmLeave = true; render(); }
      else await leaveRoom();
      return;
    }
    if (button.dataset.action === 'keep-room') { state.confirmLeave = false; render(); return; }
    if (button.dataset.action === 'confirm-leave') { await leaveRoom(); return; }
    if (button.dataset.action === 'demo-add') {
      setRoom(await rpc('egam_demo_add', { p_room_id: state.roomId }));
      navigate(state.screen);
    }
  });

  document.addEventListener('keydown', event => {
    if (!state.confirmLeave) return;
    if (event.key === 'Escape' && !state.busy) { state.confirmLeave = false; render(); return; }
    if (event.key === 'Tab') {
      const buttons = Array.from(app.querySelectorAll('.confirm-dialog button:not(:disabled)'));
      if (buttons.length === 0) return;
      if (event.shiftKey && document.activeElement === buttons[0]) { event.preventDefault(); buttons[buttons.length - 1].focus(); }
      else if (!event.shiftKey && document.activeElement === buttons[buttons.length - 1]) { event.preventDefault(); buttons[0].focus(); }
    }
  });

  const adminOpen = document.getElementById('admin-open');
  const adminOverlay = document.getElementById('admin-overlay');
  const adminLogin = document.getElementById('admin-login-form');
  const adminPassword = document.getElementById('admin-password');
  const adminActions = document.getElementById('admin-actions');
  const adminConfirm = document.getElementById('admin-confirm');
  const adminMessage = document.getElementById('admin-message');
  let adminToken = '';
  let adminGeneration = 0;
  function adminStatus(message = '') { adminMessage.textContent = message; adminMessage.hidden = !message; }
  function closeAdmin() {
    adminGeneration++;
    adminToken = ''; adminPassword.value = ''; adminLogin.hidden = false; adminActions.hidden = true;
    adminConfirm.hidden = true; adminStatus(); adminOverlay.hidden = true; adminOpen.focus();
  }
  adminOpen.hidden = demo;
  adminOpen.addEventListener('click', () => { adminOverlay.hidden = false; adminPassword.focus(); });
  document.getElementById('admin-close').addEventListener('click', closeAdmin);
  adminOverlay.addEventListener('click', event => { if (event.target === adminOverlay) closeAdmin(); });
  document.addEventListener('keydown', event => {
    if (!adminOverlay.hidden && event.key === 'Escape') closeAdmin();
    if (!adminOverlay.hidden && event.key === 'Tab') {
      const controls = Array.from(adminOverlay.querySelectorAll('button:not([disabled]), input:not([disabled])')).filter(el => el.getClientRects().length);
      if (!controls.length) return;
      if (event.shiftKey && document.activeElement === controls[0]) { event.preventDefault(); controls[controls.length - 1].focus(); }
      else if (!event.shiftKey && document.activeElement === controls[controls.length - 1]) { event.preventDefault(); controls[0].focus(); }
    }
  });
  adminLogin.addEventListener('submit', async event => {
    event.preventDefault();
    const generation = adminGeneration;
    const button = adminLogin.querySelector('button');
    button.disabled = true; adminStatus();
    try {
      const result = await rpc('egam_intro_admin_login', { p_password: adminPassword.value });
      if (generation !== adminGeneration) return;
      adminPassword.value = '';
      if (!result?.ok) {
        adminStatus(result?.error === 'locked' ? '입력 시도가 너무 많습니다. 잠시 후 다시 시도해 주세요.' : '비밀번호가 올바르지 않습니다.');
        return;
      }
      adminToken = result.token; adminLogin.hidden = true; adminActions.hidden = false;
      document.getElementById('admin-reset').focus();
    } catch { adminStatus('연결을 확인한 뒤 다시 시도해 주세요.'); }
    finally { button.disabled = false; }
  });
  document.getElementById('admin-reset').addEventListener('click', () => {
    adminActions.hidden = true; adminConfirm.hidden = false; adminStatus(); document.getElementById('admin-cancel').focus();
  });
  document.getElementById('admin-cancel').addEventListener('click', () => {
    adminConfirm.hidden = true; adminActions.hidden = false; document.getElementById('admin-reset').focus();
  });
  document.getElementById('admin-confirm-reset').addEventListener('click', async event => {
    const generation = adminGeneration;
    const button = event.currentTarget; button.disabled = true; adminStatus();
    try {
      const result = await rpc('egam_intro_admin_reset', { p_token: adminToken });
      if (generation !== adminGeneration) return;
      if (!result?.ok) {
        adminToken = ''; adminConfirm.hidden = true; adminLogin.hidden = false;
        adminStatus('관리자 확인이 만료되었습니다. 비밀번호를 다시 입력해 주세요.'); return;
      }
      adminToken = ''; adminConfirm.hidden = true; adminLogin.hidden = false;
      clearRegistration();
      adminStatus('모든 방이 초기화되었습니다. 참가자는 이름을 다시 입력해야 합니다.');
    } catch { adminStatus('초기화하지 못했습니다. 연결을 확인한 뒤 다시 시도해 주세요.'); }
    finally { button.disabled = false; }
  });

  async function start() {
    document.getElementById('preview-banner').hidden = !demo;
    if (!state.name || !state.token) { navigate('name'); return; }
    if (!configured && !demo) { navigate('rooms'); return; }
    await refresh();
  }
  window.addEventListener('online', refresh);
  window.addEventListener('pageshow', refresh);
  window.addEventListener('storage', event => { if (event.key === registrationKey) syncRegistration(); });
  document.addEventListener('visibilitychange', () => { if (!document.hidden) refresh(); });
  setInterval(() => { if (!document.hidden) refresh(); }, 2500);
  start();
})();
