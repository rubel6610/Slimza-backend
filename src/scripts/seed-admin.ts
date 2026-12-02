import 'dotenv/config';
import { PrismaMariaDb } from '@prisma/adapter-mariadb';
import { PrismaClient } from '../generated/prisma/client.js';
import { getDatabaseConnectionConfig } from '../prisma/db-config.util.js';
import { hashPassword } from '../auth/crypto.util.js';

/** One-off: create (or promote) the admin from ADMIN_EMAIL / ADMIN_PASSWORD / ADMIN_NAME. Run by hand. */
const email = process.env.ADMIN_EMAIL?.trim().toLowerCase();
const password = process.env.ADMIN_PASSWORD || '';
const name = process.env.ADMIN_NAME?.trim() || 'Admin';
console.log("email:",email,"password:",password,name);
if (!email || password.length < 6) {
  console.error('Set ADMIN_EMAIL and ADMIN_PASSWORD (at least 6 characters).');
  process.exit(1);
}

const { poolOptions, connectionString } = getDatabaseConnectionConfig();
const prisma = new PrismaClient({ adapter: new PrismaMariaDb(poolOptions || connectionString) });

try {
  const passwordHash = await hashPassword(password);
  const now = new Date();
  const user = await prisma.user.upsert({
    where: { email },
    create: { email, name, firstName: name, passwordHash, role: 'ADMIN', isEmailVerified: true, emailVerifiedAt: now },
    update: { role: 'ADMIN', passwordHash, isEmailVerified: true, emailVerifiedAt: now },
    select: { email: true, role: true },
  });
  console.log(`Admin ready: ${user.email} (${user.role})`);
} finally {
  await prisma.$disconnect();
}