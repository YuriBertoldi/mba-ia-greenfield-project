import { DomainException } from '../common/exceptions/domain.exception';

/** The authenticated user has no channel (data inconsistency). */
export class ChannelNotFoundException extends DomainException {
  constructor() {
    super('CHANNEL_NOT_FOUND', 404, 'Channel not found');
  }
}
