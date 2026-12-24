import { type MessageCode, type MessageParams, message } from '@qa-gard/core';
import { BadRequestException, ConflictException, ForbiddenException, NotFoundException } from 'hinojs';

// A refusal carries its code and parameters beside the English `detail`, so that the
// dashboard can say it in the reader's language and anything else can still read it.
const fields = (code: MessageCode, detail: string, params?: MessageParams) => ({ detail, ...message(code, params) });

export const notFound = (code: MessageCode, detail: string, params?: MessageParams) =>
	new NotFoundException(fields(code, detail, params));
export const badRequest = (code: MessageCode, detail: string, params?: MessageParams) =>
	new BadRequestException(fields(code, detail, params));
export const conflict = (code: MessageCode, detail: string, params?: MessageParams) =>
	new ConflictException(fields(code, detail, params));
export const forbidden = (code: MessageCode, detail: string, params?: MessageParams) =>
	new ForbiddenException(fields(code, detail, params));
