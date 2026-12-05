import bcrypt from 'bcryptjs';
import { Router } from 'express';
import { createStaffSchema, managerPinSchema } from '@dine/shared';
import { conflict, forbidden } from '../lib/errors.js';
import { Prisma, prisma } from '../lib/prisma.js';
import { hashPin } from '../lib/tokens.js';
import { requireAuth, requireRole, tenant } from '../middleware/auth.js';

export const staffRouter = Router();
staffRouter.use(requireAuth, requireRole('OWNER', 'MANAGER'));

const publicFields = {
  id: true,
  name: true,
  role: true,
  email: true,
  phone: true,
  status: true,
  lastLoginAt: true,
  createdAt: true,
} as const;

staffRouter.get('/', async (req, res) => {
  const { restaurantId } = tenant(req);
  const staff = await prisma.user.findMany({
    where: { restaurantId },
    select: { ...publicFields, pinHash: true },
    orderBy: [{ role: 'asc' }, { name: 'asc' }],
  });
  // Never send the hash; only whether a PIN is set.
  res.json(staff.map(({ pinHash, ...s }) => ({ ...s, hasPin: Boolean(pinHash) })));
});

staffRouter.post('/', async (req, res) => {
  const { restaurantId, role } = tenant(req);
  const input = createStaffSchema.parse(req.body);
  if (input.role === 'MANAGER' && role !== 'OWNER') {
    throw forbidden('Only the owner can add managers');
  }

  try {
    const user = await prisma.user.create({
      data: {
        restaurantId,
        name: input.name,
        role: input.role,
        phone: input.phone,
        email: input.email,
        passwordHash: input.password ? await bcrypt.hash(input.password, 12) : undefined,
        pinHash: input.pin ? hashPin(restaurantId, input.pin) : undefined,
      },
      select: publicFields,
    });
    res.status(201).json(user);
  } catch (err) {
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
      const target = String(err.meta?.target ?? '');
      throw conflict(
        target.includes('email')
          ? 'This email is already in use'
          : 'Another staff member already uses this PIN',
        target.includes('email') ? 'EMAIL_TAKEN' : 'PIN_TAKEN',
      );
    }
    throw err;
  }
});

/**
 * An owner's or manager's own approval PIN (Day 11). It approves discounts, reopened bills and
 * refunds on a till; it does not sign anyone in. The password is asked again to set it.
 */
staffRouter.put('/me/pin', async (req, res) => {
  const { restaurantId, userId } = tenant(req);
  const input = managerPinSchema.parse(req.body);
  const me = await prisma.user.findUniqueOrThrow({ where: { id: userId } });
  if (!me.passwordHash || !(await bcrypt.compare(input.password, me.passwordHash)))
    throw forbidden('That password is not right', 'BAD_PASSWORD');
  try {
    await prisma.user.update({
      where: { id: userId },
      data: { pinHash: hashPin(restaurantId, input.pin) },
    });
  } catch (err) {
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002')
      throw conflict('Another staff member already uses this PIN', 'PIN_TAKEN');
    throw err;
  }
  res.json({ hasPin: true });
});
