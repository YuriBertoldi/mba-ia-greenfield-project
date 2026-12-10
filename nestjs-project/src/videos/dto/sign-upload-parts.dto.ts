import {
  ArrayMaxSize,
  ArrayMinSize,
  ArrayUnique,
  IsArray,
  IsInt,
} from 'class-validator';
import { MAX_PARTS_PER_REQUEST } from '../videos.constants';

export class SignUploadPartsDto {
  /**
   * Part numbers to sign (1–100 unique integers). The range `1..partCount`
   * is checked against the upload layout (`INVALID_UPLOAD_PARTS`).
   */
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(MAX_PARTS_PER_REQUEST)
  @ArrayUnique()
  @IsInt({ each: true })
  partNumbers: number[];
}
