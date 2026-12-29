/**
 * Safely promotes an existing user account to ADMIN role in PostgreSQL (Neon/local).
 * Usage:
 *   node scripts/promote-admin.js meenadau8@gmail.com
 * Or via env:
 *   ADMIN_EMAIL=meenadau8@gmail.com node scripts/promote-admin.js
 */
require('dotenv').config();
const prisma = require('../src/config/db');

async function main() {
  const email = String(process.argv[2] || process.env.ADMIN_EMAIL || '').trim().toLowerCase();
  if (!email || !email.includes('@')) {
    console.error('Usage: node scripts/promote-admin.js <user-email>');
    process.exit(1);
  }

  const user = await prisma.user.findUnique({
    where: { email },
    select: { id: true, name: true, email: true, role: true },
  });

  if (!user) {
    console.error(`User not found for email: ${email}. Please sign up on JhoomRahi first.`);
    process.exit(1);
  }

  const updated = await prisma.user.update({
    where: { id: user.id },
    data: { role: 'ADMIN', isVerified: true },
    select: { id: true, name: true, email: true, role: true, isVerified: true },
  });

  console.log('Successfully promoted user to ADMIN:', updated);
  console.log('Note: The user must log out and log back in (or refresh session) so the UI picks up role=ADMIN.');
}

main()
  .catch((err) => {
    console.error('Failed to promote admin:', err.message);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
