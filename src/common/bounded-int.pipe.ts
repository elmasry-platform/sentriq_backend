import { BadRequestException, PipeTransform } from '@nestjs/common';
import { asciiDigits } from './ascii-digits';

/** Whole number in [min, max] from a path or query string; anything else is 400 (a huge value would otherwise reach the DB as an int overflow and come back as 502). */
export class BoundedIntPipe implements PipeTransform<unknown, number> {
  constructor(private readonly min = 1, private readonly max = 1_000_000) {}
  transform(v: unknown): number {
    // The global ValidationPipe (transform: true) may already have turned the string into a number from the parameter type; accept both.
    const n = typeof v === 'number' ? v : typeof v === 'string' && /^\d{1,9}$/.test(asciiDigits(v)) ? Number(asciiDigits(v)) : NaN;
    if (!Number.isInteger(n) || n < this.min || n > this.max) throw new BadRequestException('invalid_integer');
    return n;
  }
}
