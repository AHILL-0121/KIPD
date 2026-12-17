'use client';

import Link from 'next/link';
import { Button } from '@/components/ui/button';
import { Home, ArrowLeft } from 'lucide-react';
import { Kip3D } from '@/components/mascot/Kip3D';

export default function NotFound() {
  return (
    <div className="min-h-screen bg-canvas flex items-center justify-center px-4 py-16">
      <div className="max-w-3xl w-full text-center">
        
        {/* 4-Mascot-4 Design */}
        <div className="flex items-center justify-center gap-4 mb-8">
          {/* First 4 */}
          <div className="text-[12rem] sm:text-[14rem] font-display font-bold text-stone-200 leading-none select-none">
            4
          </div>
          
          {/* Guest owl replaces the 0 */}
          <div className="relative">
            <Kip3D size={220} mood="lost" />
          </div>

          {/* Second 4 */}
          <div className="text-[12rem] sm:text-[14rem] font-display font-bold text-stone-200 leading-none select-none">
            4
          </div>
        </div>
        
        <p className="text-sm font-mono text-amber-600 uppercase tracking-wide mb-4">
          Oops! This page seems to have wandered off...
        </p>
        
        <h1 className="text-4xl sm:text-5xl font-display font-bold text-ink mb-6">
          Page Not Found
        </h1>
        
        <p className="text-lg text-ink-muted mb-12 max-w-md mx-auto leading-relaxed">
          The page you&apos;re looking for doesn&apos;t exist or has been moved. 
          Let me help you find your way back!
        </p>
        
        <div className="flex flex-col sm:flex-row items-center justify-center gap-4">
          <Link href="/">
            <Button variant="primary" size="lg" className="gap-2 min-w-[140px]">
              <Home className="h-5 w-5" />
              Go Home
            </Button>
          </Link>
          
          <Button 
            variant="ghost" 
            size="lg" 
            className="gap-2 min-w-[140px]"
            onClick={() => window.history.back()}
          >
            <ArrowLeft className="h-5 w-5" />
            Go Back
          </Button>
        </div>
      </div>
    </div>
  );
}
