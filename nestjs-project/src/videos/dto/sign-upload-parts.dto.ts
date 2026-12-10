import { ApiProperty } from '@nestjs/swagger';
import {
  ArrayMaxSize,
  ArrayMinSize,
  ArrayUnique,
  IsArray,
  IsInt,
} from 'class-validator';
import { MAX_PARTS_PER_REQUEST } from '../videos.constants';

export class SignUploadPartsDto {
  @ApiProperty({
    description:
      'Part numbers to sign (1-100 unique integers, each within 1..partCount)',
    type: [Number],
    example: [1, 2, 3],
    minItems: 1,
    maxItems: MAX_PARTS_PER_REQUEST,
    uniqueItems: true,
  })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(MAX_PARTS_PER_REQUEST)
  @ArrayUnique()
  @IsInt({ each: true })
  partNumbers: number[];
}
