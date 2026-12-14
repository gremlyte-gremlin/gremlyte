import { NextResponse } from 'next/server';
import pkg from '../../../package.json';

export const dynamic = 'force-dynamic';

// Cheap tell for whether a dashboard change actually shipped vs. an agent
// hallucinating that it made one. Bump package.json's version whenever
// Gremlyte code changes; BUILD_TIME is stamped at Docker build time
// (see Dockerfile ARG/ENV BUILD_TIME). If the number in the header doesn't
// move after an agent claims to have deployed a change, the deploy didn't
// actually happen.
export async function GET() {
  return NextResponse.json({
    version: pkg.version,
    buildTime: process.env.BUILD_TIME || null,
  });
}
