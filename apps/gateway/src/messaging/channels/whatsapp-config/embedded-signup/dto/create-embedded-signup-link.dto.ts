import { IsIn, IsNotEmpty, IsOptional, IsString } from 'class-validator';
import {
  CreateEmbeddedSignupLinkDto as CreateEmbeddedSignupLinkContract,
  WHATSAPP_ONBOARDING_TYPES,
  WhatsAppOnboardingType,
  YCLOUD_ONBOARDING_LOCALES,
  YCloudOnboardingLocale,
} from '@tesseract/types';

export class CreateEmbeddedSignupLinkDto implements CreateEmbeddedSignupLinkContract {
  /** Workflow al que quedan ligados los números que se vinculen. Debe ser de la organización. */
  @IsNotEmpty()
  @IsString()
  workflowId: string;

  @IsIn(WHATSAPP_ONBOARDING_TYPES)
  onboardingType: WhatsAppOnboardingType;

  /** Idioma de la página de YCloud. Sin él, `en_US`. */
  @IsOptional()
  @IsIn(YCLOUD_ONBOARDING_LOCALES)
  locale?: YCloudOnboardingLocale;
}
