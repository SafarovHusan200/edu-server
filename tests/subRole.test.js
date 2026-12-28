// O'qituvchi sub-roli (psixolog): admin belgilaydi, rol o'zgarsa bekor bo'ladi,
// requirePsychTestManager faqat psixolog va adminlarni o'tkazadi
const request = require('supertest');
const express = require('express');
const app = require('../src/app');
const User = require('../src/modules/users/user.model');
const UserActivity = require('../src/modules/user-activity/userActivity.model');
const authenticate = require('../src/middleware/authenticate');
const requirePsychTestManager = require('../src/middleware/requirePsychTestManager');
const errorHandler = require('../src/middleware/errorHandler');
const { createUser } = require('./helpers');

const setSubRole = (id, token, body) =>
  request(app).patch(`/api/v1/users/${id}/sub-role`).set('Authorization', `Bearer ${token}`).send(body);

describe('PATCH /users/:id/sub-role', () => {
  test.each(['admin', 'superadmin'])("%s psixolog qiladi va qaytarib oddiy o'qituvchi qiladi", async (role) => {
    const { user: actor, token } = await createUser({ role });
    const { user: teacher, token: teacherToken } = await createUser({ role: 'teacher' });
    expect(teacher.subRole).toBeNull();

    const res = await setSubRole(teacher._id, token, { subRole: 'psychologist' });
    expect(res.status).toBe(200);
    expect(res.body.data.user.subRole).toBe('psychologist');

    const me = await request(app).get('/api/v1/auth/me').set('Authorization', `Bearer ${teacherToken}`);
    expect(me.body.data.user.subRole).toBe('psychologist');

    // O'zgarishsiz takror so'rov jurnalga yozilmaydi
    await setSubRole(teacher._id, token, { subRole: 'psychologist' });
    const log = await UserActivity.find({ user: teacher._id, type: 'sub_role_changed' });
    expect(log).toHaveLength(1);
    expect(log[0].actor.toString()).toBe(actor._id.toString());
    expect(log[0].meta).toEqual({ from: null, to: 'psychologist' });

    const back = await setSubRole(teacher._id, token, { subRole: null });
    expect(back.status).toBe(200);
    expect((await User.findById(teacher._id)).subRole).toBeNull();
  });

  test("o'qituvchi o'ziga sub-rol bera olmaydi (sub-role va /me orqali)", async () => {
    const { user, token } = await createUser({ role: 'teacher' });
    expect((await setSubRole(user._id, token, { subRole: 'psychologist' })).status).toBe(403);
    await request(app)
      .patch('/api/v1/users/me')
      .set('Authorization', `Bearer ${token}`)
      .send({ name: 'Yangi ism', subRole: 'psychologist' });
    expect((await User.findById(user._id)).subRole).toBeNull();
  });

  test("teacher bo'lmaganga 400, noto'g'ri yoki yo'q qiymatga 422", async () => {
    const { token } = await createUser({ role: 'admin' });
    const { user: student } = await createUser();
    const { user: teacher } = await createUser({ role: 'teacher' });
    expect((await setSubRole(student._id, token, { subRole: 'psychologist' })).status).toBe(400);
    expect((await setSubRole(teacher._id, token, { subRole: 'boshqa' })).status).toBe(422);
    expect((await setSubRole(teacher._id, token, {})).status).toBe(422);
  });

  test("rol o'zgarsa sub-rol bekor bo'ladi", async () => {
    const { token } = await createUser({ role: 'superadmin' });
    const { user } = await createUser({ role: 'teacher', subRole: 'psychologist' });
    const res = await request(app)
      .patch(`/api/v1/users/${user._id}`)
      .set('Authorization', `Bearer ${token}`)
      .send({ role: 'director' });
    expect(res.status).toBe(200);
    expect((await User.findById(user._id)).subRole).toBeNull();
  });
});

describe('requirePsychTestManager', () => {
  const probe = express();
  probe.get('/', authenticate, requirePsychTestManager, (req, res) => res.sendStatus(200));
  probe.use(errorHandler);

  test.each([
    [{ role: 'teacher', subRole: 'psychologist' }, 200],
    [{ role: 'admin' }, 200],
    [{ role: 'superadmin' }, 200],
    [{ role: 'teacher' }, 403],
    [{ role: 'student' }, 403],
    [{ role: 'parent' }, 403],
    [{ role: 'director' }, 403],
  ])('%j → %i', async (overrides, status) => {
    const { token } = await createUser(overrides);
    const res = await request(probe).get('/').set('Authorization', `Bearer ${token}`);
    expect(res.status).toBe(status);
    if (status === 403) expect(res.body).toMatchObject({ success: false, message: "Ruxsat yo'q" });
  });
});
