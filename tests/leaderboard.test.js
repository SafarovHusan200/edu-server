const request = require('supertest');
const app = require('../src/app');
const User = require('../src/modules/users/user.model');
const { createUser } = require('./helpers');

describe('Leaderboard', () => {
  test('studentlar diamant bo\'yicha kamayish tartibida qaytadi, teacher/admin chiqmaydi', async () => {
    const { user: low, token } = await createUser({ role: 'student' });
    const { user: high } = await createUser({ role: 'student' });
    const { user: mid } = await createUser({ role: 'student' });
    const { user: teacher } = await createUser({ role: 'teacher' });

    await User.findByIdAndUpdate(low._id, { diamonds: 5 });
    await User.findByIdAndUpdate(high._id, { diamonds: 100, tarif: 'premium' });
    await User.findByIdAndUpdate(mid._id, { diamonds: 40 });
    await User.findByIdAndUpdate(teacher._id, { diamonds: 999 });

    const res = await request(app)
      .get('/api/v1/users/leaderboard')
      .set('Authorization', `Bearer ${token}`);

    expect(res.status).toBe(200);
    const { leaderboard } = res.body.data;

    expect(leaderboard.map((entry) => entry.diamonds)).toEqual([100, 40, 5]);
    expect(leaderboard[0].rank).toBe(1);
    expect(leaderboard[0].tarif).toBe('premium');
    expect(leaderboard[1].tarif).toBe('standart');
    expect(leaderboard.find((entry) => entry._id === teacher._id.toString())).toBeUndefined();
  });

  test("sinf bo'yicha filtr: ro'yxat, o'rinlar va me shu sinf ichida", async () => {
    const make = async (number, letter, diamonds) => {
      const made = await createUser({ role: 'student', grade: { number, letter } });
      await User.findByIdAndUpdate(made.user._id, { diamonds });
      return made;
    };
    const mine = await make(7, 'A', 10);
    await make(7, 'A', 30);
    await make(7, 'B', 20);
    await make(8, 'A', 100);
    const get = async (query) =>
      request(app).get('/api/v1/users/leaderboard').query(query).set('Authorization', `Bearer ${mine.token}`);

    const seven = (await get({ grade: 7 })).body.data;
    expect(seven.leaderboard.map((e) => [e.rank, e.diamonds])).toEqual([[1, 30], [2, 20], [3, 10]]);
    expect(seven.leaderboard[1].grade).toEqual({ number: 7, letter: 'B' });
    expect(seven.meta.total).toBe(3);
    expect(seven.me).toEqual({ rank: 3, diamonds: 10 });

    const sevenA = (await get({ grade: 7, gradeLetter: 'A' })).body.data;
    expect(sevenA.leaderboard.map((e) => e.diamonds)).toEqual([30, 10]);
    expect(sevenA.me).toEqual({ rank: 2, diamonds: 10 });

    const eight = (await get({ grade: 8 })).body.data;
    expect(eight.me).toBeNull();
    expect(eight.classes).toEqual([
      { number: 7, letter: 'A', count: 2 },
      { number: 7, letter: 'B', count: 1 },
      { number: 8, letter: 'A', count: 1 },
    ]);

    expect((await get({})).body.data.me.rank).toBe(4);
    expect((await get({ grade: 12 })).status).toBe(422);
    expect((await get({ gradeLetter: 'Z' })).status).toBe(422);
  });
});
