import { Test, TestingModule } from '@nestjs/testing';
import { PlatformMaintenanceService } from './platform-maintenance.actions';
import { PrismaService } from '@/platform/database/prisma.service';
import { ToolsService } from '@/automation/tools/core/tools.service';
import { CfdiRetryService } from '@/billing/invoice/cfdi-retry.service';

describe('PlatformMaintenanceService', () => {
  let service: PlatformMaintenanceService;

  const mockPrismaService = {
    userVerification: {
      deleteMany: jest.fn(),
    },
    refreshToken: {
      deleteMany: jest.fn(),
    },
    userNotification: {
      updateMany: jest.fn(),
    },
    processedWebhookEvent: {
      deleteMany: jest.fn(),
    },
  };

  const mockToolsService = {
    probeAllCredentials: jest.fn(),
  };

  const mockCfdiRetryService = {
    retryPending: jest.fn(() => Promise.resolve({ attempted: 0, stamped: 0, failed: 0 })),
  };

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        PlatformMaintenanceService,
        { provide: PrismaService, useValue: mockPrismaService },
        { provide: ToolsService, useValue: mockToolsService },
        { provide: CfdiRetryService, useValue: mockCfdiRetryService },
      ],
    }).compile();

    service = module.get<PlatformMaintenanceService>(PlatformMaintenanceService);
    jest.clearAllMocks();
  });

  it('should be defined', () => {
    expect(service).toBeDefined();
  });

  describe('runVerificationCleanup (userVerification)', () => {
    it('should delete expired user verifications', async () => {
      mockPrismaService.userVerification.deleteMany.mockResolvedValue({ count: 5 });
      await service.runVerificationCleanup();
      expect(mockPrismaService.userVerification.deleteMany).toHaveBeenCalled();
    });
  });

  describe('runRefreshTokenCleanup', () => {
    it('should delete expired/revoked refresh tokens', async () => {
      mockPrismaService.refreshToken.deleteMany.mockResolvedValue({ count: 10 });
      await service.runRefreshTokenCleanup();
      expect(mockPrismaService.refreshToken.deleteMany).toHaveBeenCalled();
    });
  });

  describe('runNotificationCleanup', () => {
    it('should auto-soft-delete read notifications', async () => {
      mockPrismaService.userNotification.updateMany.mockResolvedValue({ count: 3 });
      await service.runNotificationCleanup();
      expect(mockPrismaService.userNotification.updateMany).toHaveBeenCalledWith(
        expect.objectContaining({
          data: { deletedAt: expect.any(Date) },
          where: expect.objectContaining({ isRead: true }),
        }),
      );
    });
  });

  describe('runProcessedWebhookEventCleanup', () => {
    it('should delete webhook dedup claims older than 30 days', async () => {
      mockPrismaService.processedWebhookEvent.deleteMany.mockResolvedValue({ count: 7 });
      await service.runProcessedWebhookEventCleanup();
      expect(mockPrismaService.processedWebhookEvent.deleteMany).toHaveBeenCalledWith({
        where: { processedAt: { lt: expect.any(Date) } },
      });
    });
  });

  describe('runToolCredentialProbe', () => {
    it('should probe connected tool credentials', async () => {
      mockToolsService.probeAllCredentials.mockResolvedValue(12);
      await service.runToolCredentialProbe();
      expect(mockToolsService.probeAllCredentials).toHaveBeenCalled();
    });

    it('should swallow probe failures so the scheduler keeps running', async () => {
      mockToolsService.probeAllCredentials.mockRejectedValue(new Error('kms down'));
      await expect(service.runToolCredentialProbe()).resolves.toBe(0);
    });
  });
});
