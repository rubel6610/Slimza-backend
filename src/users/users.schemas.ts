import { z } from 'zod';
import { archiveFilterSchema } from '../common/archive/archive.js';
import { listQuerySchema } from '../common/pagination/pagination.js';

export const uuidParamSchema = z.string().uuid('Invalid identifier');

export const updateProfileSchema = z.object({
  firstName: z.string().trim().min(1, 'First name is required').max(80).optional(),
  lastName: z.string().trim().max(80).optional(),
  name: z.string().trim().min(1).max(120).optional(),
  email: z.string().trim().toLowerCase().email('Please enter a valid email address').optional(),
  phone: z.string().trim().max(40).optional(),
  birthday: z.string().trim().max(30).optional(),
  avatarUrl: z.string().trim().max(500).optional(),
});

export const presignAvatarSchema = z.object({
  filename: z.string().trim().min(1, 'Filename is required').max(120),
  contentType: z.enum([
    'image/jpeg',
    'image/jpg',
    'image/png',
    'image/webp',
    'image/gif',
  ]),
});
export type PresignAvatarInput = z.infer<typeof presignAvatarSchema>;

export const createAddressSchema = z.object({
  label: z.string().trim().max(50).optional().default('Address'),
  name: z.string().trim().min(1, 'Full name is required').max(120),
  line1: z.string().trim().min(1, 'Address line 1 is required').max(200),
  line2: z.string().trim().max(200).optional(),
  city: z.string().trim().min(1, 'City is required').max(100),
  district: z.string().trim().max(100).optional(),
  postcode: z.string().trim().min(1, 'Postcode is required').max(30),
  country: z.string().trim().min(1, 'Country is required').max(100),
  phone: z.string().trim().max(40).optional().default(''),
  isDefault: z.boolean().optional(),
});

export const updateAddressSchema = createAddressSchema.partial();

export type UpdateProfileInput = z.infer<typeof updateProfileSchema>;
export type CreateAddressInput = z.infer<typeof createAddressSchema>;
export type UpdateAddressInput = z.infer<typeof updateAddressSchema>;

/** Customer closes their own account (soft delete; an admin can restore it). */
export const deleteMyAccountSchema = z.object({
  password: z.string().min(1, 'Enter your password to confirm'),
  reason: z.string().trim().max(500).optional().default(''),
});
export type DeleteMyAccountInput = z.infer<typeof deleteMyAccountSchema>;

/** Admin user list: `?archived=exclude|only|include&status=ACTIVE|SUSPENDED`. */
export const adminUsersQuerySchema = z.object({
  archived: archiveFilterSchema,
  status: z.enum(['ACTIVE', 'SUSPENDED']).optional(),
});
export type AdminUsersQuery = z.infer<typeof adminUsersQuerySchema>;

/**
 * GET /users/paged — the reusable list query (page, limit, q, sort) plus this
 * endpoint's own filters. Example:
 *   /users/paged?page=2&limit=20&q=rubel&sort=name:asc&status=ACTIVE&role=CUSTOMER
 */
export const adminUsersPageQuerySchema = listQuerySchema({
  sortable: ['createdAt', 'name', 'email', 'loyaltyPoints'],
  defaultSort: 'createdAt:desc',
}).extend({
  archived: archiveFilterSchema,
  status: z.enum(['ACTIVE', 'SUSPENDED']).optional(),
  role: z.enum(['ADMIN', 'CUSTOMER']).optional(),
  /** Archived accounts: closed by the customer themselves, or archived by an admin. */
  closedBy: z.enum(['customer', 'admin']).optional(),
  verified: z.enum(['true', 'false']).optional(),
});
export type AdminUsersPageQuery = z.infer<typeof adminUsersPageQuerySchema>;

/** Optional reason, shown to the user when they try to sign in or act. */
export const suspendUserSchema = z.object({
  reason: z.string().trim().max(500).optional(),
});
export type SuspendUserInput = z.infer<typeof suspendUserSchema>;
