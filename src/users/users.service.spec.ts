import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { vi } from 'vitest';
import { MailService } from '../mail/mail.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { StorageService } from '../storage/storage.service.js';
import { UsersService } from './users.service.js';

describe('UsersService', () => {
  let service: UsersService;
  const mockStorageService = {
    uploadFile: vi.fn(),
    createUploadUrl: vi.fn(),
    deleteFile: vi.fn().mockResolvedValue({ message: 'ok' }),
  };
  const mockPrisma = {
    user: {
      findUnique: vi.fn(),
      update: vi.fn(),
      findMany: vi.fn(),
      delete: vi.fn(),
    },
    address: {
      count: vi.fn(),
      findFirst: vi.fn(),
    },
    $transaction: vi.fn(),
  };

  beforeEach(async () => {
    vi.clearAllMocks();
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        UsersService,
        { provide: PrismaService, useValue: mockPrisma },
        { provide: MailService, useValue: { sendAccountDeletedEmail: vi.fn(), sendAccountRestoredEmail: vi.fn() } },
        { provide: StorageService, useValue: mockStorageService },
      ],
    }).compile();

    service = module.get<UsersService>(UsersService);
  });

  it('should be defined', () => {
    expect(service).toBeDefined();
  });

  it('should return serialized user without passwordHash on getMe', async () => {
    mockPrisma.user.findUnique.mockResolvedValue({
      id: 'u1',
      name: 'Alex Morgan',
      firstName: 'Alex',
      lastName: 'Morgan',
      email: 'alex@example.com',
      passwordHash: 'secret-hash',
      phone: '',
      birthday: '',
      avatarUrl: '',
      role: 'CUSTOMER',
      isEmailVerified: true,
      emailVerifiedAt: new Date(),
      deletionRequestedAt: null,
      createdAt: new Date(),
      updatedAt: new Date(),
      addresses: [],
    });

    const result = await service.getMe('u1');
    expect(result.email).toBe('alex@example.com');
    expect('passwordHash' in result).toBe(false);
  });

  describe('updateMe — admin email is fixed', () => {
    const admin = {
      id: 'a1', name: 'Shop Admin', firstName: 'Shop', lastName: 'Admin', email: 'admin@example.com',
      passwordHash: 'h', phone: '', birthday: '', avatarUrl: '', role: 'ADMIN', isEmailVerified: true,
      emailVerifiedAt: new Date(), deletionRequestedAt: null, createdAt: new Date(), updatedAt: new Date(),
    };

    it('refuses a new email for an admin and changes nothing', async () => {
      mockPrisma.user.findUnique.mockResolvedValue(admin);
      await expect(service.updateMe('a1', { email: 'other@example.com' })).rejects.toThrow(ForbiddenException);
      expect(mockPrisma.user.update).not.toHaveBeenCalled();
    });

    it('lets an admin save other details (same email is fine)', async () => {
      mockPrisma.user.findUnique.mockResolvedValue(admin);
      mockPrisma.user.update.mockResolvedValue({ ...admin, phone: '0123', addresses: [] });
      const result = await service.updateMe('a1', { email: 'admin@example.com', phone: '0123' });
      expect(result.email).toBe('admin@example.com');
      expect(mockPrisma.user.update.mock.calls[0][0].data.email).toBe('admin@example.com');
    });

    it('still lets a customer change their email', async () => {
      mockPrisma.user.findUnique.mockResolvedValueOnce({ ...admin, role: 'CUSTOMER' }).mockResolvedValueOnce(null);
      mockPrisma.user.update.mockResolvedValue({ ...admin, role: 'CUSTOMER', email: 'new@example.com', addresses: [] });
      const result = await service.updateMe('a1', { email: 'new@example.com' });
      expect(result.email).toBe('new@example.com');
    });
  });

  it('findPage filters archived accounts by who closed them, and by verified email', async () => {
    mockPrisma.user.count = vi.fn().mockResolvedValue(0);
    mockPrisma.user.findMany.mockResolvedValue([]);
    const base = { page: 1, limit: 10, q: 'ali', sort: 'createdAt:desc' as const, archived: 'only' as const };
    await service.findPage({ ...base, closedBy: 'customer', verified: 'false' });
    const where = mockPrisma.user.findMany.mock.calls[0][0].where;
    expect(where).toMatchObject({ deletedAt: { not: null }, isEmailVerified: false });
    expect(where.OR.map((o: Record<string, unknown>) => Object.keys(o)[0])).toEqual(['name', 'firstName', 'lastName', 'email', 'phone']);
    await service.findPage({ ...base, closedBy: 'admin' });
    expect(mockPrisma.user.findMany.mock.calls[1][0].where).toMatchObject({ deletedAt: null });
    expect(mockPrisma.user.findMany.mock.calls[1][0].skip).toBe(0);
    expect(mockPrisma.user.findMany.mock.calls[1][0].take).toBe(10);
  });

  it('rejects unsupported avatar mime types', async () => {
    await expect(
      service.updateAvatar('u1', {
        buffer: Buffer.from('hello'),
        mimetype: 'text/plain',
        originalname: 'note.txt',
        size: 5,
      }),
    ).rejects.toThrow(BadRequestException);
  });

  it('uploads avatar to MinIO and deletes previous MinIO avatar', async () => {
    const existingUser = {
      id: 'u1',
      name: 'Alex Morgan',
      firstName: 'Alex',
      lastName: 'Morgan',
      email: 'alex@example.com',
      passwordHash: 'secret-hash',
      phone: '',
      birthday: '',
      avatarUrl: 'http://127.0.0.1:9000/slimza-files/avatars/old-avatar.png',
      role: 'CUSTOMER',
      isEmailVerified: true,
      emailVerifiedAt: new Date(),
      deletionRequestedAt: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    };
    mockPrisma.user.findUnique.mockResolvedValue(existingUser);
    mockStorageService.uploadFile.mockResolvedValue({
      key: 'avatars/new-avatar.png',
      url: 'http://127.0.0.1:9000/slimza-files/avatars/new-avatar.png',
    });
    mockPrisma.user.update.mockResolvedValue({
      ...existingUser,
      avatarUrl: 'http://127.0.0.1:9000/slimza-files/avatars/new-avatar.png',
      addresses: [],
    });

    const file = {
      buffer: Buffer.from('img'),
      mimetype: 'image/png',
      originalname: 'photo.png',
      size: 100,
    };
    const result = await service.updateAvatar('u1', file);

    expect(mockStorageService.uploadFile).toHaveBeenCalledWith(file, 'avatars');
    expect(result.avatarUrl).toBe('http://127.0.0.1:9000/slimza-files/avatars/new-avatar.png');
    expect(mockStorageService.deleteFile).toHaveBeenCalledWith('avatars/old-avatar.png');
  });

  it('removes avatar from MinIO on removeAvatar', async () => {
    const existingUser = {
      id: 'u1',
      name: 'Alex Morgan',
      firstName: 'Alex',
      lastName: 'Morgan',
      email: 'alex@example.com',
      passwordHash: 'secret-hash',
      phone: '',
      birthday: '',
      avatarUrl: 'http://127.0.0.1:9000/slimza-files/avatars/old-avatar.png',
      role: 'CUSTOMER',
      isEmailVerified: true,
      emailVerifiedAt: new Date(),
      deletionRequestedAt: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    };
    mockPrisma.user.findUnique.mockResolvedValue(existingUser);
    mockPrisma.user.update.mockResolvedValue({
      ...existingUser,
      avatarUrl: '',
      addresses: [],
    });

    const result = await service.removeAvatar('u1');

    expect(result.avatarUrl).toBe('');
    expect(mockStorageService.deleteFile).toHaveBeenCalledWith('avatars/old-avatar.png');
  });

  it('creates a presigned upload URL for avatars', async () => {
    mockStorageService.createUploadUrl.mockResolvedValue({
      key: 'avatars/uuid.png',
      uploadUrl: 'http://127.0.0.1:9000/slimza-files/avatars/uuid.png?sig=1',
      url: 'http://127.0.0.1:9000/slimza-files/avatars/uuid.png',
    });

    const result = await service.presignAvatar({
      filename: 'me.png',
      contentType: 'image/png',
    });

    expect(mockStorageService.createUploadUrl).toHaveBeenCalledWith(
      'avatars',
      'me.png',
      'image/png',
    );
    expect(result.url).toBe('http://127.0.0.1:9000/slimza-files/avatars/uuid.png');
  });

  it('deletes previous MinIO avatar when updateMe saves a new avatarUrl', async () => {
    const existingUser = {
      id: 'u1',
      name: 'Alex Morgan',
      firstName: 'Alex',
      lastName: 'Morgan',
      email: 'alex@example.com',
      passwordHash: 'secret-hash',
      phone: '',
      birthday: '',
      avatarUrl: 'http://127.0.0.1:9000/slimza-files/avatars/old-avatar.png',
      role: 'CUSTOMER',
      isEmailVerified: true,
      emailVerifiedAt: new Date(),
      deletionRequestedAt: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    };
    mockPrisma.user.findUnique.mockResolvedValue(existingUser);
    mockPrisma.user.update.mockResolvedValue({
      ...existingUser,
      avatarUrl: 'http://127.0.0.1:9000/slimza-files/avatars/new-avatar.png',
      addresses: [],
    });

    const result = await service.updateMe('u1', {
      avatarUrl: 'http://127.0.0.1:9000/slimza-files/avatars/new-avatar.png',
    });

    expect(result.avatarUrl).toBe('http://127.0.0.1:9000/slimza-files/avatars/new-avatar.png');
    expect(mockStorageService.deleteFile).toHaveBeenCalledWith('avatars/old-avatar.png');
  });
});
