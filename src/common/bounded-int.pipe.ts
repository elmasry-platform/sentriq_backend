import { BadRequestException, PipeTransform } from '@nestjs/common';

/** Whole number in [min, max] from a path or query string; anything else is 400 (a huge value would otherwise reach the DB as an int overflow and come back as 502). */
export class BoundedIntPipe implements PipeTransform<unknown, number> {
  constructor(private readonly min = 1, private readonly max = 1_000_000) {}
  transform(v: unknown): number {
    if (typeof v !== 'string' || !/^\d{1,9}$/.test(v)) throw new BadRequestException('invalid_integer');
    const n = Number(v);
    if (n < this.min || n > this.max) throw new BadRequestException('invalid_integer');
    return n;
  }
}
