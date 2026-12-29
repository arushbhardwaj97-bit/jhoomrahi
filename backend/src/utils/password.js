const bcrypt = require('bcrypt');
const argon2 = require('argon2');

const BCRYPT_HASH_REGEX = /^\$2[aby]\$\d{2}\$/;
const ARGON2ID_HASH_REGEX = /^\$argon2id\$/;

const getArgon2Options = () => {
  const isTest = process.env.NODE_ENV === 'test';
  return {
    type: argon2.argon2id,
    memoryCost: Number(process.env.ARGON2_MEMORY_COST) || (isTest ? 4096 : 65536),
    timeCost: Number(process.env.ARGON2_TIME_COST) || (isTest ? 1 : 3),
    parallelism: Number(process.env.ARGON2_PARALLELISM) || 1,
  };
};

const isBcryptHash = (hash) => typeof hash === 'string' && BCRYPT_HASH_REGEX.test(hash);
const isArgon2Hash = (hash) => typeof hash === 'string' && ARGON2ID_HASH_REGEX.test(hash);

/**
 * Hashes a plaintext secret (password, security answer, OTP) using Argon2id.
 * @param {string} plain
 * @returns {Promise<string>}
 */
const hashPassword = async (plain) => {
  if (typeof plain !== 'string' || plain.length === 0) {
    throw new Error('Cannot hash an empty secret.');
  }
  return argon2.hash(plain, getArgon2Options());
};

/**
 * Verifies a plaintext secret against either an Argon2id hash or a legacy bcrypt hash.
 * Signals `needsRehash: true` whenever a valid legacy bcrypt hash is verified so callers
 * can transparently upgrade the stored hash to Argon2id.
 *
 * @param {string} plain
 * @param {string} storedHash
 * @returns {Promise<{ valid: boolean, needsRehash: boolean, algorithm: 'argon2id' | 'bcrypt' | 'unknown' }>}
 */
const verifyPasswordWithMigration = async (plain, storedHash) => {
  if (typeof plain !== 'string' || typeof storedHash !== 'string' || !storedHash) {
    return { valid: false, needsRehash: false, algorithm: 'unknown' };
  }

  if (isArgon2Hash(storedHash)) {
    try {
      const valid = await argon2.verify(storedHash, plain);
      let needsRehash = false;
      if (valid && typeof argon2.needsRehash === 'function') {
        needsRehash = argon2.needsRehash(storedHash, getArgon2Options());
      }
      return { valid, needsRehash, algorithm: 'argon2id' };
    } catch {
      return { valid: false, needsRehash: false, algorithm: 'argon2id' };
    }
  }

  if (isBcryptHash(storedHash)) {
    try {
      const valid = await bcrypt.compare(plain, storedHash);
      return { valid, needsRehash: valid, algorithm: 'bcrypt' };
    } catch {
      return { valid: false, needsRehash: false, algorithm: 'bcrypt' };
    }
  }

  return { valid: false, needsRehash: false, algorithm: 'unknown' };
};

/**
 * Convenience boolean verifier for callers that don't need migration metadata.
 * @param {string} plain
 * @param {string} storedHash
 * @returns {Promise<boolean>}
 */
const verifyPassword = async (plain, storedHash) => {
  const result = await verifyPasswordWithMigration(plain, storedHash);
  return result.valid;
};

module.exports = {
  getArgon2Options,
  isBcryptHash,
  isArgon2Hash,
  hashPassword,
  verifyPassword,
  verifyPasswordWithMigration,
};
