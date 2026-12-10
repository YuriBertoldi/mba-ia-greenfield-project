import { ArgumentsHost, Catch, ExceptionFilter } from '@nestjs/common';
import type { Response } from 'express';
import { RangeNotSatisfiableException } from './videos.exceptions';

/** 416 with the `Content-Range: bytes *\/<size>` header required by RFC 9110. */
@Catch(RangeNotSatisfiableException)
export class RangeNotSatisfiableFilter implements ExceptionFilter {
  catch(exception: RangeNotSatisfiableException, host: ArgumentsHost): void {
    const response = host.switchToHttp().getResponse<Response>();
    response
      .status(exception.httpStatus)
      .setHeader('Content-Range', `bytes */${exception.totalSize}`)
      .json({
        statusCode: exception.httpStatus,
        error: exception.errorCode,
        message: exception.message,
      });
  }
}
