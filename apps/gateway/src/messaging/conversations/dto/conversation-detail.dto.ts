import { ConversationMessageDto } from './conversation-message.dto';
import { ConversationDetailDto as IConversationDetailDto } from '@tesseract/types';

export class ConversationDetailDto implements IConversationDetailDto {
  id: string;
  title: string | null;
  channel: string;
  status: string;
  isHumanInTheLoop: boolean;
  needsFollowUp: boolean;
  followUpReason: string | null;
  endUserPhoneNumber: string | null;
  endUserName: string | null;
  messengerPageName: string | null;
  messageCount: number;
  lastMessageAt: Date | null;
  createdAt: Date;
  closedAt: Date | null;
  workflowId: string;
  userId: string | null;
  endUserId: string | null;
  endUserBlockedAt: Date | null;
  endUserBlockedReason: string | null;
  timezone: string;
  scheduledEventsEnabled: boolean;
  messages: ConversationMessageDto[];
}
