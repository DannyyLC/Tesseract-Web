import { Transform } from 'class-transformer';
import { IsNotEmpty, IsString, Matches } from 'class-validator';
import { ClaimOnboardingWabaDto as ClaimOnboardingWabaContract } from '@tesseract/types';

const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);

/**
 * Ids de Meta (numéricos hoy). Se acota la forma para no guardar basura, sin exigir dígitos: si
 * YCloud cambiara el formato, el reclamo no debe romperse con un 400.
 */
const META_ID = /^[A-Za-z0-9_-]{1,64}$/;

export class ClaimOnboardingWabaDto implements ClaimOnboardingWabaContract {
  @Transform(trim)
  @IsNotEmpty()
  @IsString()
  @Matches(META_ID)
  wabaId: string;

  /** Obligatorio: solo se da de alta el número que el cliente eligió en la ventana de Meta. */
  @Transform(trim)
  @IsNotEmpty()
  @IsString()
  @Matches(META_ID)
  phoneNumberId: string;
}
