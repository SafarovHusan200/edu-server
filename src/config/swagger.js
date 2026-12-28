// src/config/swagger.js

const swaggerJsdoc = require('swagger-jsdoc');

const PORT = process.env.PORT || 5000;

const idProp = { type: 'string', example: '654f1c2e8b1d2a0012a3b456' };
const timestamps = {
  createdAt: { type: 'string', format: 'date-time' },
  updatedAt: { type: 'string', format: 'date-time' },
};

const definition = {
  openapi: '3.0.3',
  info: {
    title: 'Edu Platform API',
    version: '1.0.0',
    description:
      "Edu Platform (edu-platform.uz) uchun REST API hujjatlari. Barcha endpoint'lar `/api/v1` prefiksi ostida joylashgan.",
    contact: { name: 'Husan Safarov' },
  },
  servers: [
    { url: `http://localhost:${PORT}/api/v1`, description: 'Local server' },
    { url: 'https://edu-server.husandev.uz/api/v1', description: 'Production server' },
    { url: 'https://edu-server.husandev.uz/api/v1', description: 'Production server (Contabo)' },
  ],
  tags: [
    { name: 'Auth', description: "Ro'yxatdan o'tish, kirish, Telegram orqali autentifikatsiya" },
    { name: 'Users', description: 'Foydalanuvchi profili va admin boshqaruvi' },
    { name: 'Categories', description: 'Kurs kategoriyalari' },
    { name: 'BookCategories', description: 'Kitob kategoriyalari' },
    { name: 'Books', description: 'Kutubxona (bepul kitoblar)' },
    { name: 'Courses', description: 'Kurslar' },
    { name: 'Lessons', description: 'Darslar' },
    { name: 'Enrollment', description: 'Kursga yozilish' },
    { name: 'Reviews', description: 'Kurs sharhlari' },
    { name: 'Notifications', description: 'Bildirishnomalar' },
    { name: 'Quizzes', description: 'Testlar, savollar va urinishlar' },
    { name: 'Payment', description: "To'lovlar (Multicard)" },
    { name: 'Rewards', description: "Sovg'alar do'koni va almashtirishlar" },
    { name: 'Certificates', description: 'Sertifikatlar' },
    { name: 'Stats', description: "Statistika (o'qituvchi)" },
    { name: 'PromoCodes', description: 'Promokodlar' },
    {
      name: 'DailySpin',
      description: 'Kunlik barabon (savol-javob orqali diamond yutish, streak)',
    },
    { name: 'SpinQuestions', description: 'Kunlik barabon savollari banki (admin boshqaruvi)' },
    { name: 'Media', description: 'Himoyalangan dars video/material fayllari (imzolangan havola)' },
    {
      name: 'LiveQuiz',
      description:
        "Jonli viktorina (doska): savollar to'plami, PIN, natijalar. O'yinning o'zi — Socket.IO /live-quiz",
    },
    {
      name: 'BoardLessons',
      description:
        "Super-ustoz → Interaktiv dars (doska): slaydlar va mashqlar. Kurs darslari (Lessons) bilan aloqasi yo'q",
    },
    {
      name: 'Zakovat',
      description:
        "Super-ustoz → Zakovat (doska): savollar to'plamlari. Jamoalar va ballar faqat o'yin paytida doskada yuritiladi",
    },
    { name: 'PsychTests', description: "Psixologik va kasbga yo'naltirish testlari (A/B juftliklar)" },
  ],
  components: {
    securitySchemes: {
      bearerAuth: {
        type: 'http',
        scheme: 'bearer',
        bearerFormat: 'JWT',
        description:
          '`Authorization: Bearer <token>` header orqali yuboriladi. Token `/auth/login` yoki `/auth/register` javobida qaytadi.',
      },
    },
    schemas: {
      PsychTestInput: {
        type: 'object',
        required: ['title'],
        properties: {
          title: { type: 'string', example: 'Kasblar testi (9-11 sinf)' },
          description: { type: 'string' },
          isActive: { type: 'boolean', default: true },
          availableFrom: { type: 'string', format: 'date-time', nullable: true, description: 'Umumiy ochilish vaqti' },
          availableUntil: { type: 'string', format: 'date-time', nullable: true, description: 'Umumiy tugash vaqti' },
          maxAttempts: { type: 'integer', nullable: true, minimum: 1, description: 'null — cheklanmagan' },
          timeLimit: { type: 'integer', nullable: true, minimum: 1, description: 'Ishlash vaqti, daqiqa' },
          targetGrades: {
            type: 'array',
            description: "Bo'sh — hamma sinfga. Vaqt berilmasa umumiysi ishlaydi",
            items: {
              type: 'object',
              required: ['number'],
              properties: {
                number: { type: 'integer', minimum: 1, maximum: 11 },
                letter: { type: 'string', nullable: true, description: 'null — barcha parallellar' },
                availableFrom: { type: 'string', format: 'date-time', nullable: true },
                availableUntil: { type: 'string', format: 'date-time', nullable: true },
                maxAttempts: { type: 'integer', nullable: true, minimum: 1, description: 'null — cheklanmagan' },
                timeLimit: { type: 'integer', nullable: true, minimum: 1, description: 'Ishlash vaqti, daqiqa' },
              },
            },
          },
          types: {
            type: 'array',
            minItems: 2,
            items: {
              type: 'object',
              required: ['code', 'name'],
              properties: {
                code: { type: 'string', example: 'R' },
                name: { type: 'string', example: 'Realistik tip' },
                description: { type: 'string' },
                professions: { type: 'array', items: { type: 'string' }, example: ['Muhandis'] },
              },
            },
          },
        },
      },
      PsychQuestionInput: {
        type: 'object',
        required: ['order', 'optionA', 'optionB'],
        properties: Object.fromEntries([
          ['order', { type: 'integer', minimum: 1 }],
          ...['optionA', 'optionB'].map((side) => [
            side,
            {
              type: 'object',
              properties: {
                label: { type: 'string', example: 'Muhandis' },
                typeCode: { type: 'string', example: 'R' },
              },
            },
          ]),
        ]),
      },
      SuccessResponse: {
        type: 'object',
        properties: {
          success: { type: 'boolean', example: true },
          statusCode: { type: 'integer', example: 200 },
          message: { type: 'string', example: 'Muvaffaqiyatli' },
          data: { type: 'object', nullable: true },
        },
      },
      ErrorResponse: {
        type: 'object',
        properties: {
          success: { type: 'boolean', example: false },
          statusCode: { type: 'integer', example: 400 },
          message: { type: 'string', example: 'Xatolik yuz berdi' },
        },
      },
      ValidationErrorResponse: {
        type: 'object',
        properties: {
          success: { type: 'boolean', example: false },
          statusCode: { type: 'integer', example: 422 },
          message: { type: 'string', example: 'Validatsiya xatosi' },
          errors: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                field: { type: 'string', example: 'phone' },
                message: { type: 'string', example: "Telefon raqam formati noto'g'ri" },
              },
            },
          },
        },
      },
      Grade: {
        type: 'object',
        nullable: true,
        properties: {
          number: { type: 'integer', minimum: 1, maximum: 11, example: 9 },
          letter: { type: 'string', enum: ['A', 'B', 'V', 'C', 'D', 'E', 'F', null], example: 'A' },
        },
      },
      User: {
        type: 'object',
        properties: {
          _id: idProp,
          name: { type: 'string', example: 'Aliyev Vali' },
          phone: { type: 'string', example: '+998901234567' },
          telegramId: { type: 'number', nullable: true },
          telegramUsername: { type: 'string', nullable: true },
          avatar: { type: 'string', nullable: true },
          grade: { $ref: '#/components/schemas/Grade' },
          role: { type: 'string', enum: ['student', 'teacher', 'parent', 'director', 'admin', 'superadmin'] },
          subRole: {
            type: 'string',
            nullable: true,
            enum: ['psychologist', null],
            description: "Faqat role='teacher' uchun; null — oddiy o'qituvchi",
          },
          tarif: { type: 'string', enum: ['standart', 'premium'] },
          premiumExpiresAt: {
            type: 'string',
            format: 'date-time',
            nullable: true,
            description:
              "Premium tugash sanasi — shu sana o'tsa authenticate/login vaqtida avtomatik tarif='standart'ga qaytariladi",
          },
          isVerified: { type: 'boolean' },
          verifiedBy: {
            type: 'object',
            nullable: true,
            description: 'Tasdiqlagan admin/superadmin (populate qilingan)',
            properties: {
              _id: idProp,
              name: { type: 'string' },
              phone: { type: 'string' },
              role: { type: 'string' },
            },
          },
          verifiedAt: { type: 'string', format: 'date-time', nullable: true },
          isBlocked: { type: 'boolean' },
          balance: { type: 'number', description: "So'mda, hisob balansi" },
          diamonds: { type: 'integer', description: "O'yin ichi valyuta" },
          lastLogin: { type: 'string', format: 'date-time', nullable: true },
          ...timestamps,
        },
      },
      AuthPayload: {
        type: 'object',
        properties: {
          user: { $ref: '#/components/schemas/User' },
          token: { type: 'string', description: 'JWT token' },
        },
      },
      Category: {
        type: 'object',
        properties: {
          _id: idProp,
          name: { type: 'string', example: 'Matematika' },
          slug: { type: 'string', example: 'matematika' },
          description: { type: 'string' },
          icon: { type: 'string', nullable: true },
          isActive: { type: 'boolean' },
          ...timestamps,
        },
      },
      BookCategory: {
        type: 'object',
        properties: {
          _id: idProp,
          name: { type: 'string', example: 'Badiiy adabiyot' },
          slug: { type: 'string', example: 'badiiy-adabiyot' },
          description: { type: 'string' },
          icon: { type: 'string', nullable: true },
          isActive: { type: 'boolean' },
          ...timestamps,
        },
      },
      Book: {
        type: 'object',
        properties: {
          _id: idProp,
          title: { type: 'string' },
          author: { type: 'string' },
          description: { type: 'string' },
          category: { oneOf: [idProp, { $ref: '#/components/schemas/BookCategory' }] },
          grade: { type: 'integer', nullable: true, minimum: 1, maximum: 11 },
          uploadedBy: { oneOf: [idProp, { $ref: '#/components/schemas/User' }] },
          coverImage: { type: 'string', nullable: true },
          file: { type: 'string', nullable: true },
          fileSize: { type: 'integer', nullable: true, description: 'Baytda' },
          isPublished: { type: 'boolean' },
          downloadsCount: { type: 'integer' },
          ...timestamps,
        },
      },
      Course: {
        type: 'object',
        properties: {
          _id: idProp,
          title: { type: 'string' },
          description: { type: 'string' },
          category: { oneOf: [idProp, { $ref: '#/components/schemas/Category' }] },
          teacher: { oneOf: [idProp, { $ref: '#/components/schemas/User' }] },
          thumbnail: { type: 'string', nullable: true },
          price: { type: 'integer', description: "Tiyinda (1 so'm = 100 tiyin), 0 = bepul" },
          isPublished: { type: 'boolean' },
          ratingAvg: { type: 'number' },
          ratingCount: { type: 'integer' },
          lessonsCount: {
            type: 'integer',
            description:
              "Darslar soni — GET /courses, GET /courses/{id} va GET /enrollment/my|{id} (course) javoblarida bo'ladi",
          },
          studentsCount: {
            type: 'integer',
            description:
              "Yozilganlar soni (bekor qilinganlar hisobga olinmaydi) — GET /courses va GET /courses/{id} javoblarida bo'ladi",
          },
          ...timestamps,
        },
      },
      Lesson: {
        type: 'object',
        properties: {
          _id: idProp,
          course: idProp,
          title: { type: 'string' },
          description: { type: 'string' },
          content: { type: 'string' },
          videoUrl: {
            type: 'string',
            nullable: true,
            description: "faqat videoStatus 'ready' bo'lmaganda (none/processing/failed) qaytadi",
          },
          videoStatus: {
            type: 'string',
            enum: ['none', 'processing', 'ready', 'failed'],
            description: "o'zimiz yuklagan mp4 HLS'ga o'tkazilgan holati",
          },
          video: {
            type: 'object',
            nullable: true,
            description: "faqat videoStatus='ready' bo'lsa qaytadi",
            properties: { type: { type: 'string', enum: ['hls'] }, url: { type: 'string' } },
          },
          watermark: {
            type: 'string',
            nullable: true,
            description:
              "ko'rayotgan foydalanuvchining ismi, video ustiga overlay sifatida chiqariladi",
          },
          attachments: { type: 'array', items: { type: 'string' } },
          order: { type: 'integer' },
          durationMinutes: { type: 'integer', nullable: true },
          ...timestamps,
        },
      },
      Enrollment: {
        type: 'object',
        properties: {
          _id: idProp,
          student: { oneOf: [idProp, { $ref: '#/components/schemas/User' }] },
          course: { oneOf: [idProp, { $ref: '#/components/schemas/Course' }] },
          status: { type: 'string', enum: ['active', 'completed', 'cancelled'] },
          paymentRef: { ...idProp, nullable: true },
          completedLessons: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                lesson: idProp,
                completedAt: { type: 'string', format: 'date-time' },
              },
            },
          },
          enrolledAt: { type: 'string', format: 'date-time' },
          progress: {
            type: 'integer',
            minimum: 0,
            maximum: 100,
            description:
              "completedLessons.length / kursdagi darslar soni * 100, har /lessons/:id/complete'da qayta hisoblanadi",
          },
          ...timestamps,
        },
      },
      Review: {
        type: 'object',
        properties: {
          _id: idProp,
          course: idProp,
          student: { oneOf: [idProp, { $ref: '#/components/schemas/User' }] },
          rating: { type: 'integer', minimum: 1, maximum: 5 },
          comment: { type: 'string' },
          ...timestamps,
        },
      },
      Notification: {
        type: 'object',
        properties: {
          _id: idProp,
          user: idProp,
          type: {
            type: 'string',
            enum: ['payment', 'enrollment', 'quiz', 'lesson', 'reward', 'system'],
          },
          title: { type: 'string' },
          message: { type: 'string' },
          isRead: { type: 'boolean' },
          meta: { type: 'object' },
          ...timestamps,
        },
      },
      Quiz: {
        type: 'object',
        properties: {
          _id: idProp,
          title: { type: 'string' },
          description: { type: 'string' },
          targetType: { type: 'string', enum: ['course', 'lesson', 'standalone'] },
          targetId: { ...idProp, nullable: true },
          createdBy: { oneOf: [idProp, { $ref: '#/components/schemas/User' }] },
          passingScore: { type: 'integer', minimum: 0, maximum: 100 },
          maxAttempts: {
            type: 'integer',
            minimum: 1,
            description:
              "Standart (fallback) qiymat — targetGrades'da alohida override qilinmagan sinflar uchun. Haqiqiy limit uchun targetGrades[].effectiveMaxAttempts'ga qarang",
          },
          timeLimit: {
            type: 'integer',
            description:
              "Standart (fallback) qiymat (daqiqada) — targetGrades'da alohida override qilinmagan sinflar uchun. Haqiqiysi uchun targetGrades[].effectiveTimeLimit'ga qarang",
          },
          targetGrades: {
            type: 'array',
            description:
              "Quiz yechishi mumkin bo'lgan sinflar (bir nechtasi bo'lishi mumkin, masalan 3-A, 3-B, 4-A). Har birining o'z availableFrom/availableUntil, maxAttempts, timeLimit override'i bo'lishi mumkin.",
            items: {
              type: 'object',
              properties: {
                number: { type: 'integer', minimum: 1, maximum: 11 },
                letter: {
                  type: 'string',
                  enum: ['A', 'B', 'V', 'C', 'D', 'E', 'F'],
                  nullable: true,
                  description: 'null — shu raqamdagi barcha parallel sinflar',
                },
                availableFrom: {
                  type: 'string',
                  format: 'date-time',
                  nullable: true,
                  description: 'Shu sinf uchun alohida boshlanish vaqti',
                },
                availableUntil: { type: 'string', format: 'date-time', nullable: true },
                maxAttempts: {
                  type: 'integer',
                  nullable: true,
                  description:
                    "Shu sinf uchun alohida urinishlar soni (bo'sh — quiz.maxAttempts ishlaydi)",
                },
                timeLimit: {
                  type: 'integer',
                  nullable: true,
                  description:
                    "Shu sinf uchun alohida ishlash vaqti, daqiqada (bo'sh — quiz.timeLimit ishlaydi)",
                },
                effectiveMaxAttempts: {
                  type: 'integer',
                  description:
                    "Haqiqiy ruxsat etilgan urinishlar soni (standart tarif — har doim 1, premium — so'ralgan qiymat). Faqat GET javoblarida hisoblanib qo'shiladi.",
                },
                effectiveTimeLimit: {
                  type: 'integer',
                  description:
                    "Shu sinf uchun haqiqiy ishlash vaqti, daqiqada. Faqat GET javoblarida hisoblanib qo'shiladi.",
                },
              },
            },
          },
          availableFrom: {
            type: 'string',
            format: 'date-time',
            nullable: true,
            description: "targetGrades'da alohida ko'rsatilmagan sinflar uchun umumiy standart",
          },
          availableUntil: { type: 'string', format: 'date-time', nullable: true },
          isActive: { type: 'boolean' },
          ...timestamps,
        },
      },
      QuestionOption: {
        type: 'object',
        properties: {
          label: { type: 'string', example: 'A' },
          text: { type: 'string', example: "Noto'g'ri javob" },
        },
      },
      Question: {
        type: 'object',
        properties: {
          _id: idProp,
          quiz: idProp,
          text: { type: 'string' },
          type: { type: 'string', enum: ['multiple_choice', 'true_false', 'open_ended'] },
          options: { type: 'array', items: { $ref: '#/components/schemas/QuestionOption' } },
          correctAnswer: {
            description:
              'multiple_choice → variant indeksi (0..n), true_false → true/false, open_ended → null',
            nullable: true,
          },
          sampleAnswer: { type: 'string', nullable: true },
          points: { type: 'integer', minimum: 1 },
          order: { type: 'integer' },
          ...timestamps,
        },
      },
      QuizAttemptAnswer: {
        type: 'object',
        properties: {
          question: idProp,
          givenAnswer: { nullable: true },
          isCorrect: { type: 'boolean' },
          pointsEarned: { type: 'number' },
          feedback: { type: 'string', nullable: true },
        },
      },
      QuizAttempt: {
        type: 'object',
        properties: {
          _id: idProp,
          quiz: { oneOf: [idProp, { $ref: '#/components/schemas/Quiz' }] },
          student: { oneOf: [idProp, { $ref: '#/components/schemas/User' }] },
          answers: { type: 'array', items: { $ref: '#/components/schemas/QuizAttemptAnswer' } },
          totalPoints: { type: 'number' },
          earnedPoints: { type: 'number' },
          scorePercent: { type: 'number' },
          passed: { type: 'boolean' },
          diamondsAwarded: { type: 'boolean' },
          status: { type: 'string', enum: ['in_progress', 'submitted', 'reviewed', 'expired'] },
          attemptNumber: { type: 'integer' },
          startedAt: { type: 'string', format: 'date-time' },
          submittedAt: { type: 'string', format: 'date-time', nullable: true },
          durationSeconds: { type: 'integer', nullable: true },
          ...timestamps,
        },
      },
      Payment: {
        type: 'object',
        properties: {
          _id: idProp,
          user: idProp,
          invoiceId: { type: 'string' },
          method: {
            type: 'string',
            enum: ['multicard', 'balance'],
            description: "To'lov qanday amalga oshirilgani",
          },
          paymentMethod: {
            type: 'string',
            enum: ['card', 'balance'],
            description:
              "`method`ning soddalashtirilgan ko'rinishi — faqat GET /payment/my va GET /payment javoblarida qo'shiladi",
          },
          amount: { type: 'integer', description: 'Tiyinda' },
          purpose: { type: 'string', enum: ['wallet', 'course', 'premium', 'donation'] },
          plan: {
            type: 'string',
            enum: ['30d', '90d', '180d', '365d'],
            nullable: true,
            description: "purpose='premium' bo'lganda tanlangan reja",
          },
          course: { ...idProp, nullable: true },
          promoCode: { ...idProp, nullable: true },
          discountPercent: { type: 'number', nullable: true },
          status: {
            type: 'string',
            enum: ['draft', 'progress', 'billing', 'hold', 'success', 'error', 'revert', 'expired'],
            description:
              "'expired' — to'lanmay qolgan draft (Multicard'da tekshirilgan), yozuv o'chirilmaydi",
          },
          receiptUrl: { type: 'string', nullable: true },
          paymentTime: { type: 'string', format: 'date-time', nullable: true },
          ...timestamps,
        },
      },
      PromoCode: {
        type: 'object',
        description: "Faqat premium sotib olishda qo'llanadi (purpose='premium')",
        properties: {
          _id: idProp,
          code: { type: 'string', example: 'EDU2026' },
          discountPercent: { type: 'integer', minimum: 1, maximum: 100 },
          expiresAt: { type: 'string', format: 'date-time', nullable: true },
          maxUses: { type: 'integer', nullable: true },
          usedCount: { type: 'integer' },
          isActive: { type: 'boolean' },
          ...timestamps,
        },
      },
      SpinQuestion: {
        type: 'object',
        properties: {
          _id: idProp,
          category: { type: 'string', enum: ['knowledge', 'logic'] },
          grade: {
            type: 'integer',
            minimum: 1,
            maximum: 11,
            nullable: true,
            description: "category='logic' bo'lsa null",
          },
          question: { type: 'string' },
          options: { type: 'array', items: { type: 'string' }, minItems: 4, maxItems: 4 },
          correctIndex: { type: 'integer', minimum: 0, maximum: 3 },
          isActive: { type: 'boolean' },
          createdBy: idProp,
          ...timestamps,
        },
      },
      Reward: {
        type: 'object',
        properties: {
          _id: idProp,
          title: { type: 'string' },
          description: { type: 'string' },
          image: { type: 'string', nullable: true },
          cost: { type: 'integer', description: 'Diamonddagi narxi' },
          stock: { type: 'integer', nullable: true, description: 'null = cheksiz' },
          isActive: { type: 'boolean' },
          premiumOnly: {
            type: 'boolean',
            description: "true bo'lsa faqat premium studentlar almashtira oladi",
          },
          order: {
            type: 'integer',
            description:
              "Katalogdagi o'rni (admin PATCH /rewards/reorder bilan belgilaydi). Kichigi oldinda; teng bo'lsa — yangisi oldinda",
          },
          ...timestamps,
        },
      },
      RewardRedemption: {
        type: 'object',
        description:
          'Bosqichlar: pending → approved → delivered (yoki pending/approved → rejected)',
        properties: {
          _id: idProp,
          student: { oneOf: [idProp, { $ref: '#/components/schemas/User' }] },
          reward: { oneOf: [idProp, { $ref: '#/components/schemas/Reward' }] },
          diamondsSpent: { type: 'integer' },
          status: { type: 'string', enum: ['pending', 'approved', 'rejected', 'delivered'] },
          approvedBy: { oneOf: [idProp, { $ref: '#/components/schemas/User' }], nullable: true },
          approvedAt: { type: 'string', format: 'date-time', nullable: true },
          rejectedBy: { oneOf: [idProp, { $ref: '#/components/schemas/User' }], nullable: true },
          rejectedAt: { type: 'string', format: 'date-time', nullable: true },
          rejectReason: { type: 'string' },
          deliveredBy: { oneOf: [idProp, { $ref: '#/components/schemas/User' }], nullable: true },
          deliveredAt: { type: 'string', format: 'date-time', nullable: true },
          deliveryNote: { type: 'string' },
          ...timestamps,
        },
      },
      Certificate: {
        type: 'object',
        properties: {
          _id: idProp,
          student: { oneOf: [idProp, { $ref: '#/components/schemas/User' }] },
          course: { oneOf: [idProp, { $ref: '#/components/schemas/Course' }] },
          certificateNumber: { type: 'string', example: 'CERT-654F1C2E8B1D' },
          pdfPath: { type: 'string' },
          issuedAt: { type: 'string', format: 'date-time' },
          ...timestamps,
        },
      },
    },
    parameters: {
      IdParam: {
        name: 'id',
        in: 'path',
        required: true,
        schema: { type: 'string' },
        description: 'MongoDB ObjectId',
      },
    },
    responses: {
      Unauthorized: {
        description: "Token yo'q yoki yaroqsiz",
        content: { 'application/json': { schema: { $ref: '#/components/schemas/ErrorResponse' } } },
      },
      Forbidden: {
        description: "Ruxsat yo'q (rol mos kelmadi)",
        content: { 'application/json': { schema: { $ref: '#/components/schemas/ErrorResponse' } } },
      },
      NotFound: {
        description: 'Topilmadi',
        content: { 'application/json': { schema: { $ref: '#/components/schemas/ErrorResponse' } } },
      },
      ValidationError: {
        description: 'Validatsiya xatosi',
        content: {
          'application/json': { schema: { $ref: '#/components/schemas/ValidationErrorResponse' } },
        },
      },
    },
  },
  security: [{ bearerAuth: [] }],
};

const options = {
  definition,
  apis: ['./src/modules/**/*.routes.js', './src/routes/*.js'],
};

module.exports = swaggerJsdoc(options);
