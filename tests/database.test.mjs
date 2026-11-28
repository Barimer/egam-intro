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
    assert.deepEqual(await state(1, 99), { member: false });
    const leader = roles.find(item => item.role === 'leader').who;
    const other = roles.find(item => item.role !== 'leader').who;
    const setName = who => call('select public.egam_intro_set_team_name($1, $2, $3) as result', [1, token(who), '트리케라톱스']);
    await assert.rejects(setName(other), /leader_only/);
    assert.equal((await setName(leader)).team_name, '트리케라톱스');
    assert.equal((await state(1, other)).team_name, '트리케라톱스');
    assert.equal(await call('select public.egam_intro_leave_room($1, $2) as result', [1, token(other)]), true);
    const waitingAgain = await state(1, leader);
    assert.equal(waitingAgain.ready, false);
    assert.equal(waitingAgain.role, null);
    assert.equal(waitingAgain.team_name, null);
    assert.equal(waitingAgain.members.length, 3);
    assert.deepEqual(await state(1, other), { member: false });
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
    await assert.rejects(db.query('select * from public.egam_intro_participants'), /permission denied/);
    await db.exec('reset role');
  } finally {
    await db.close();
  }
});
