const mongoose = require('mongoose');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');

const userSchema = new mongoose.Schema(
  {
    name: {
      type: String,
      required: true,
      trim: true,
    },

    password: {
      type: String,
      minlength: 6,
      default: null,
    },

    phone: {
      type: String,
      required: true,
      trim: true,
    },

    telegramId: {
      type: Number,
      unique: true,
      sparse: true,
    },

    telegramUsername: {
      type: String,
      default: null,
    },

    // Ota-ona bot havolasi (t.me/<bot>?start=p_KOD) orqali ro'yxatdan o'tganda farzandining
    // kodi shu yerda kutib turadi: admin hisobni tasdiqlashi bilan farzand avtomatik ulanadi
    pendingParentCode: {
      type: String,
      default: null,
    },

    avatar: {
      type: String,
      default: null,
    },

    grade: {
      number: {
        type: Number,
        min: 1,
        max: 11,
        default: null,
      },
      letter: {
        type: String,
        enum: ['A', 'B', 'V', 'C', 'D', 'E', 'F', null],
        default: null,
      },
    },

    role: {
      type: String,
      enum: ['student', 'teacher', 'parent', 'director', 'admin', 'superadmin'],
      required: true,
    },

    // Faqat role='teacher' uchun ma'noli (boshqa rollarda pre('validate') null qiladi).
    // Yangi sub-rol (masalan 'methodist', 'librarian') shu enum'ga qo'shiladi.
    subRole: {
      type: String,
      enum: ['psychologist', null],
      default: null,
    },

    tarif: {
      type: String,
      enum: ['standart', 'premium'],
      default: 'standart',
    },

    // Premium tugash sanasi (1/3/6/12 oylik reja sotib olinganda o'rnatiladi/uzaytiriladi).
    // tarif='standart' bo'lsa yoki muddatsiz eski holat bo'lsa — null.
    // Muddati o'tgan bo'lsa downgradeIfPremiumExpired() orqali (authenticate middleware
    // va login vaqtida chaqiriladi) avtomatik tarif='standart'ga qaytariladi.
    premiumExpiresAt: {
      type: Date,
      default: null,
    },

    // Hech bir ro'yxatdan o'tish yo'li (telefon+parol, Telegram bot) avtomatik true
    // bermaydi (2026-11-07'dan) — faqat admin/superadmin tomonidan yaratilgan userlar va
    // PATCH /users/:id/verify orqali tasdiqlanganlar true bo'ladi. Tasdiqlanmaguncha login
    // qila olmaydi (authenticate middleware, auth.service.js login/verifyTelegramOtp/
    // verifyTelegramWebApp'da tekshiriladi).
    isVerified: {
      type: Boolean,
      default: false,
    },

    // Qaysi admin/superadmin tasdiqlagani va qachon — auditlik uchun
    verifiedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      default: null,
    },

    verifiedAt: {
      type: Date,
      default: null,
    },

    isBlocked: {
      type: Boolean,
      default: false,
    },

    balance: {
      type: Number,
      default: 0,
    },

    // Testlarni topshirish va darslarni tugatish uchun beriladigan o'yin ichi valyuta
    diamonds: {
      type: Number,
      default: 0,
      min: 0,
    },

    // Kunlik barabon (daily-spin) uchun holat — ketma-ket kunlar va kunlik limit shu yerda saqlanadi
    streakCount: {
      type: Number,
      default: 0,
    },

    // 'YYYY-MM-DD' (Toshkent kalendar kuni) — oxirgi marta aylantirilgan kun
    lastSpinDate: {
      type: String,
      default: null,
    },

    // lastSpinDate kuni uchun ishlatilgan aylantirishlar soni — kun almashganda 0'ga tushadi
    spinsUsedToday: {
      type: Number,
      default: 0,
    },

    // Barabon aylantirilgandan keyin chiqadigan savolga javob kutilayotgan holat
    // (POST /daily-spin/answer shu yerni tekshiradi). Javob berilgandan yoki muddati
    // o'tgandan keyin ikkisi ham null'ga qaytariladi.
    pendingSpinQuestion: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'SpinQuestion',
      default: null,
    },

    pendingSpinExpiresAt: {
      type: Date,
      default: null,
    },

    lastLogin: {
      type: Date,
      default: null,
    },

    // Logout yoki parol o'zgarganda oshadi — shu qiymat oldingi tokenlarni
    // yaroqsiz qilish uchun ishlatiladi (authenticate middleware'da tekshiriladi)
    tokenVersion: {
      type: Number,
      default: 0,
    },
  },
  { timestamps: true }
);

// GET /users/class-roster — sinf bo'yicha o'quvchilar ro'yxati uchun
userSchema.index({ role: 1, 'grade.number': 1, 'grade.letter': 1 });

userSchema.pre('save', async function () {
  if (!this.isModified('password') || !this.password) return;

  const salt = await bcrypt.genSalt(10);
  this.password = await bcrypt.hash(this.password, salt);
});

userSchema.pre('validate', async function () {
  // Rol o'zgarsa sub-rol ham bekor bo'ladi — keyin yana teacher qilinsa o'zi tiklanib qolmaydi
  if (this.role !== 'teacher' && this.subRole) this.subRole = null;

  if (this.role === 'student') {
    if (!this.grade?.number) {
      this.invalidate('grade.number', 'Sinf raqami kiritilishi shart');
    }
    if (!this.grade?.letter) {
      this.invalidate('grade.letter', 'Sinf harfi kiritilishi shart');
    }
  }
});

// Premium muddati tugagan bo'lsa avtomatik 'standart'ga qaytaradi. Bu yerda save()
// chaqirilmaydi — o'zgarish bo'lganda chaqiruvchi tomon saqlashi kerak (true qaytaradi).
// authenticate middleware va login servisida har bir so'rovda/kirishda chaqiriladi —
// shuning uchun muddat tugashini kuzatib turuvchi alohida cron/job shart emas.
userSchema.methods.downgradeIfPremiumExpired = function () {
  if (this.tarif === 'premium' && this.premiumExpiresAt && this.premiumExpiresAt <= new Date()) {
    // Faollik jurnali post('save')'da yoziladi — faqat o'zgarish haqiqatda saqlansa
    this.$locals.premiumExpiredAt = this.premiumExpiresAt;
    this.tarif = 'standart';
    this.premiumExpiresAt = null;
    return true;
  }
  return false;
};

userSchema.post('save', async function () {
  const expiredAt = this.$locals.premiumExpiredAt;
  if (!expiredAt) return;
  delete this.$locals.premiumExpiredAt;

  // Aylanma require'dan qochish uchun shu yerda yuklanadi
  const { logActivity } = require('../user-activity/userActivity.service');
  await logActivity({
    userId: this._id,
    type: 'tarif_changed',
    meta: { from: 'premium', to: 'standart', expiresAt: null, expiredAt, reason: 'expired' },
  });
});

userSchema.methods.matchPassword = async function (enteredPassword) {
  if (!this.password) return false; // telegram user parolsiz
  return bcrypt.compare(enteredPassword, this.password);
};

userSchema.methods.generateJwtToken = function () {
  return jwt.sign(
    {
      id: this._id,
      role: this.role,
      tarif: this.tarif,
      tokenVersion: this.tokenVersion,
    },
    process.env.JWT_TOKEN_SECRET,
    { expiresIn: '1d' }
  );
};

userSchema.methods.toJSON = function () {
  const obj = this.toObject();
  delete obj.password;
  delete obj.tokenVersion;
  delete obj.pendingParentCode;
  return obj;
};

module.exports = mongoose.model('User', userSchema);
