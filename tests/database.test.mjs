import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';

test('방 정원, 역할 배정, 비공개 정보와 팀장 권한', async () => {
  const db = await PGlite.create();
  const token = index => index.toString(16).padStart(64, '0');
  const call = async (sql, values = []) => (await db.query(sql, values)).rows[0]?.result;
  try {
    await db.exec('create role anon; create role authenticated;');
    await db.exec(await readFile(new URL('../supabase/schema.sql', import.meta.url), 'utf8'));
    await db.exec("insert into egam_intro_private.mafia_missions (position, mission, highlight) values (1, '하 - 테스트 미션', null), (2, '중 - 테스트 미션', null), (3, '상 - 테스트 미션 (강조할 내용)', '(강조할 내용)')");
    const list = () => call('select public.egam_intro_list_rooms() as result');
    const join = (room, who, name = `참가자 ${who}`) => call(
      'select public.egam_intro_join_room($1, $2, $3) as result', [room, token(who), name]);
    const state = (room, who) => call('select public.egam_intro_room_state($1, $2) as result', [room, token(who)]);

    assert.equal((await list()).length, 8);
    for (let i = 1; i <= 3; i++) {
      const waiting = await join(1, i);
      assert.equal(waiting.member, true);
      assert.equal(waiting.ready, false);
      assert.equal(waiting.role, null);
      assert.equal('missions' in waiting, false);
      assert.equal(waiting.members.length, i);
    }
    const ready = await join(1, 4);
    assert.equal(ready.ready, true);
    assert.equal(ready.members.length, 4);
    assert.ok(ready.members.every(member => !('role' in member) && !('token_hash' in member)));
    await assert.rejects(join(1, 5), /room_full/);
    assert.equal((await list())[0].count, 4);
    assert.equal((await join(1, 4)).member, true, '재시도는 중복 입장시키지 않음');
    await assert.rejects(join(2, 4), /already_in_room/);

    const roles = await Promise.all([1, 2, 3, 4].map(async i => ({ who: i, role: (await state(1, i)).role })));
    assert.deepEqual(roles.map(x => x.role).sort(), ['leader', 'mafia', 'member', 'member']);
    const missions = [
      '하 - 테스트 미션',
      '중 - 테스트 미션',
      '상 - 테스트 미션 (강조할 내용)',
    ];
    const highlights = [null, null, '(강조할 내용)'];
    for (const player of roles) {
      const room = await state(1, player.who);
      if (player.role === 'mafia') {
        assert.deepEqual(room.missions, missions);
        assert.deepEqual(room.mission_highlights, highlights);
      } else {
        assert.equal('missions' in room, false);
        assert.equal('mission_highlights' in room, false);
      }
    }
    assert.deepEqual(await state(1, 99), { member: false, reset_version: 0 });
    const leader = roles.find(item => item.role === 'leader').who;
    const other = roles.find(item => item.role !== 'leader').who;
    const setName = who => call('select public.egam_intro_set_team_name($1, $2, $3) as result', [1, token(who), '트리케라톱스']);
    await assert.rejects(setName(other), /leader_only/);
    assert.equal((await setName(leader)).team_name, '트리케라톱스');
    assert.equal((await state(1, other)).team_name, '트리케라톱스');
    assert.deepEqual((await state(1, roles.find(player => player.role === 'mafia').who)).missions, missions);
    assert.equal(await call('select public.egam_intro_leave_room($1, $2) as result', [1, token(other)]), true);
    const waitingAgain = await state(1, leader);
    assert.equal(waitingAgain.ready, false);
    assert.equal(waitingAgain.role, null);
    assert.equal(waitingAgain.team_name, null);
    assert.equal(waitingAgain.members.length, 3);
    assert.deepEqual(await state(1, other), { member: false, reset_version: 0 });
    assert.equal((await join(1, 5)).ready, true, '새 참가자가 오면 다시 역할 배정');
    const newPlayers = [1, 2, 3, 4].filter(i => i !== other).concat(5);
    assert.deepEqual((await Promise.all(newPlayers.map(async i => (await state(1, i)).role))).sort(), ['leader', 'mafia', 'member', 'member']);

    await join(2, 20);
    assert.equal(await call('select public.egam_intro_leave_room($1, $2) as result', [2, token(20)]), true);
    assert.equal((await list())[1].count, 0);
    await assert.rejects(join(2, 21, ''), /invalid_name/);

    const attempts = await Promise.allSettled(Array.from({ length: 8 }, (_, i) => join(3, i + 30)));
    assert.equal(attempts.filter(item => item.status === 'fulfilled').length, 4);
    assert.equal((await list())[2].count, 4);

    await db.exec('set role anon');
    assert.equal((await list()).length, 8, '익명 사용자는 공개 함수만 사용');
    const anonStates = await Promise.all(newPlayers.map(who => state(1, who)));
    assert.deepEqual(anonStates.find(room => room.role === 'mafia').missions, missions);
    assert.deepEqual(anonStates.find(room => room.role === 'mafia').mission_highlights, highlights);
    assert.ok(anonStates.filter(room => room.role !== 'mafia').every(room => !('missions' in room) && !('mission_highlights' in room)));
    await assert.rejects(db.query('select * from public.egam_intro_participants'), /permission denied/);
    await assert.rejects(db.query('select * from egam_intro_private.mafia_missions'), /permission denied/);
    await db.exec('reset role');
  } finally {
    await db.close();
  }
});

test('전체 초기화만 이전 회차의 이름과 입장 요청을 만료시킨다', async () => {
  const db = await PGlite.create();
  const call = async (sql, values = []) => (await db.query(sql, values)).rows[0].result;
  const token = '1'.repeat(64);
  const adminToken = 'a'.repeat(64);
  const join = version => call('select public.egam_intro_join_room(8, $1, $2, $3) as result', [token, '참가자', version]);
  const reset = key => call('select public.egam_intro_admin_reset($1) as result', [key]);
  try {
    await db.exec('create role anon; create role authenticated;');
    for (const file of ['schema', 'admin']) {
      await db.exec(await readFile(new URL(`../supabase/${file}.sql`, import.meta.url), 'utf8'));
    }
    await join(0);
    await call('select public.egam_intro_leave_room(8, $1) as result', [token]);
    assert.equal((await join(0)).reset_version, 0);
    await db.query("insert into egam_intro_admin_private.sessions values (encode(sha256(convert_to($1, 'UTF8')), 'hex'), now() + interval '1 minute')", [adminToken]);
    await db.exec('set role anon');
    assert.equal((await reset('invalid')).ok, false);
    assert.equal((await reset(adminToken)).ok, true);
    assert.equal((await reset(adminToken)).ok, false);
    const rooms = await call('select public.egam_intro_list_rooms() as result');
    assert.equal(rooms.length, 8);
    assert.ok(rooms.every(room => room.reset_version === 1 && room.count === 0 && !room.ready));
    assert.deepEqual(await call('select public.egam_intro_room_state(8, $1) as result', [token]), { member: false, reset_version: 1 });
    await assert.rejects(join(0), /registration_reset/);
    await assert.rejects(call('select public.egam_intro_join_room(8, $1, $2) as result', [token, '이전 참가자']), /registration_reset/);
    assert.equal((await join(1)).member, true);
  } finally { await db.close(); }
});
