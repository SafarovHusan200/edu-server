// Eski draft to'lovlarni tozalash (payment.service.js expireStaleDrafts) —
// Multicard ERROR_TRANS_NOT_READY qaytargan holatlar

jest.mock('../src/modules/payment/multicard.service');

const multicardService = require('../src/modules/payment/multicard.service');
const ApiError = require('../src/utils/ApiError');
const Payment = require('../src/modules/payment/payment.model');
const { expireStaleDrafts } = require('../src/modules/payment/payment.service');
const { createUser } = require('./helpers');

const gatewayError = (code, details) => {
  const error = new ApiError(502, `To'lov tizimida xatolik: ${details}`);
  error.gatewayCode = code;
  return error;
};

let invoiceCounter = 0;

const createOldDraft = async (userId, overrides = {}) => {
  invoiceCounter += 1;
  const payment = await Payment.create({
    user: userId,
    invoiceId: `ord_test_${Date.now()}_${invoiceCounter}`,
    multicardUuid: `uuid-${invoiceCounter}`,
    amount: 1000000,
    purpose: 'wallet',
    status: 'draft',
    ...overrides,
  });
  // createdAt'ni 2 soat oldinga suramiz — DRAFT_EXPIRE_MINUTES (60) dan eski bo'lishi uchun
  await Payment.collection.updateOne(
    { _id: payment._id },
    { $set: { createdAt: new Date(Date.now() - 2 * 60 * 60 * 1000) } }
  );
  return payment;
};

describe("expireStaleDrafts — Multicard ERROR_TRANS_NOT_READY", () => {
  let errorSpy;

  beforeEach(() => {
    jest.clearAllMocks();
    errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    errorSpy.mockRestore();
  });

  test("TRANS_NOT_READY qaytgan draft 'expired' bo'ladi, xato sifatida log qilinmaydi", async () => {
    const { user } = await createUser();
    const draft = await createOldDraft(user._id);
    multicardService.getInvoiceStatus.mockRejectedValue(
      gatewayError('ERROR_TRANS_NOT_READY', 'Транзакция завершена или не готова')
    );

    const result = await expireStaleDrafts();

    expect(result).toMatchObject({ checked: 1, expired: 1, failed: 0 });
    expect((await Payment.findById(draft._id)).status).toBe('expired');
    expect(errorSpy).not.toHaveBeenCalled();

    // Keyingi ishga tushishda qayta tekshirilmaydi
    multicardService.getInvoiceStatus.mockClear();
    const second = await expireStaleDrafts();
    expect(second.checked).toBe(0);
    expect(multicardService.getInvoiceStatus).not.toHaveBeenCalled();
  });

  test("Multicard'da topilmagan (ERROR_NOT_FOUND) draft ham 'expired' bo'ladi va qayta tekshirilmaydi", async () => {
    const { user } = await createUser();
    const draft = await createOldDraft(user._id);
    multicardService.getInvoiceStatus.mockRejectedValue(
      gatewayError('ERROR_NOT_FOUND', 'Объект не найден')
    );

    const result = await expireStaleDrafts();

    expect(result).toMatchObject({ checked: 1, expired: 1, failed: 0 });
    expect((await Payment.findById(draft._id)).status).toBe('expired');
    expect(errorSpy).not.toHaveBeenCalled();

    multicardService.getInvoiceStatus.mockClear();
    expect((await expireStaleDrafts()).checked).toBe(0);
  });

  test("boshqa Multicard xatosida draft o'zgarmaydi va keyingi safarga qoladi", async () => {
    const { user } = await createUser();
    const draft = await createOldDraft(user._id);
    multicardService.getInvoiceStatus.mockRejectedValue(gatewayError('UNKNOWN', 'timeout of 10000ms exceeded'));

    const result = await expireStaleDrafts();

    expect(result).toMatchObject({ checked: 1, expired: 0, failed: 1 });
    expect((await Payment.findById(draft._id)).status).toBe('draft');
    expect(errorSpy).toHaveBeenCalled();
  });

  test("Multicard 'success' qaytarsa draft to'langan deb belgilanadi", async () => {
    const { user } = await createUser();
    const draft = await createOldDraft(user._id);
    multicardService.getInvoiceStatus.mockResolvedValue({ payment: { status: 'success' } });

    const result = await expireStaleDrafts();

    expect(result).toMatchObject({ checked: 1, succeeded: 1, expired: 0 });
    expect((await Payment.findById(draft._id)).status).toBe('success');
  });
});
