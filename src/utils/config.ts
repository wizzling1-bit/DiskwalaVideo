/**
 * TeraWala — Global Application Configuration
 * Primary Domain: terawala.in
 * Main Keywords: TeraWala, terabox video downloader, diskwala video downloader, online video player
 */

const publicTelegramBotUsername =
  (typeof import.meta !== 'undefined' && import.meta.env?.PUBLIC_TELEGRAM_BOT_USERNAME) ||
  (typeof process !== 'undefined' && process.env?.PUBLIC_TELEGRAM_BOT_USERNAME) ||
  'Terawala_premium_bot';

export const APP_CONFIG = {
  siteName: 'TeraWala — Terabox & Diskwala Video Downloader & Online Video Player',
  siteUrl: 'https://terawala.in',
  brandShort: 'TeraWala',
  
  // Official Telegram Community Link (Updated to official)
  telegramBotUrl: `https://t.me/${publicTelegramBotUsername.replace(/^@/, '')}`,
  telegramChannelUrl: 'https://telegram.me/terawala_official',

  // Daily Free Quota
  dailyFreeLimit: 5,

  // Supabase Configuration
  supabase: {
    url: (typeof import.meta !== 'undefined' && import.meta.env?.PUBLIC_SUPABASE_URL) || (typeof process !== 'undefined' && process.env?.PUBLIC_SUPABASE_URL) || 'https://fyjeyhrkuuuxxwhjnhov.supabase.co',
    anonKey: (typeof import.meta !== 'undefined' && import.meta.env?.PUBLIC_SUPABASE_ANON_KEY) || (typeof process !== 'undefined' && process.env?.PUBLIC_SUPABASE_ANON_KEY) || 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImZ5amV5aHJrdXV1eHh3aGpuaG92Iiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTIyMTcxNTAsImV4cCI6MjEwNzc5MzE1MH0.eZIc7JQ9X3niGjNTjGmiztedCqwKpeEWrDFgE9c2VOw'
  },

  // Razorpay Configuration
  razorpay: {
    keyId: (typeof import.meta !== 'undefined' && import.meta.env?.PUBLIC_RAZORPAY_KEY_ID) || (typeof process !== 'undefined' && process.env?.PUBLIC_RAZORPAY_KEY_ID) || 'rzp_live_TzwwtKPEYYEiHK'
  },

  // Premium plans
  plans: [
    {
      id: 'plan_3day',
      tierCode: 'vip_3day',
      name: '3-Day Premium',
      price: 29,
      period: '3 Days',
      days: 3,
      links: 'Unlimited',
      badge: 'Quick Pass',
      description: 'A short Premium pass for quick downloads.',
      features: [
        'Premium access for 3 days',
        '20 queued downloads',
        'Large-file delivery up to 2 GB',
        'Temporary Telegram delivery'
      ]
    },
    {
      id: 'plan_7day',
      tierCode: 'vip_7day',
      name: '7-Day Premium',
      price: 49,
      period: '7 Days',
      days: 7,
      links: 'Unlimited',
      badge: '',
      description: 'A week of faster, higher-capacity downloads.',
      features: [
        'Premium access for 7 days',
        '20 queued downloads',
        'Large-file delivery up to 2 GB',
        'Temporary Telegram delivery'
      ]
    },
    {
      id: 'plan_15day',
      tierCode: 'vip_15day',
      name: '15-Day Premium',
      price: 79,
      period: '15 Days',
      days: 15,
      badge: 'Best Value',
      links: 'Unlimited',
      description: 'More time for regular downloads and folders.',
      features: [
        'Premium access for 15 days',
        '20 queued downloads',
        'Large-file delivery up to 2 GB',
        'Temporary Telegram delivery'
      ]
    },
    {
      id: 'plan_30day',
      tierCode: 'vip_30day',
      name: '30-Day Premium',
      price: 149,
      period: '30 Days',
      days: 30,
      badge: '',
      links: 'Unlimited',
      description: 'The full month Premium plan for frequent downloads.',
      features: [
        'Premium access for 30 days',
        '20 queued downloads',
        'Large-file delivery up to 2 GB',
        'Temporary Telegram delivery'
      ]
    }
  ],

  // Supported URL Hostnames (Terabox & Diskwala ecosystems)
  supportedHosts: [
    'terabox.com',
    'www.terabox.com',
    'teraboxapp.com',
    'www.teraboxapp.com',
    'terabox.app',
    'teraboxlink.com',
    'www.teraboxlink.com',
    '1024tera.com',
    'www.1024tera.com',
    '1024terabox.com',
    'www.1024terabox.com',
    'terasharelink.com',
    'www.terasharelink.com',
    'freeterabox.com',
    'www.freeterabox.com',
    'mirrobox.com',
    'www.mirrobox.com',
    'nephobox.com',
    'www.nephobox.com',
    '4funbox.com',
    'www.4funbox.com',
    'terabox.link',
    'www.terabox.link',
    'teraboxshare.com',
    'www.teraboxshare.com',
    'tibabox.com',
    'www.tibabox.com',
    'dubox.com',
    'www.dubox.com',
    'momerybox.com',
    'www.momerybox.com',
    'terafileshare.com',
    'www.terafileshare.com',
    'diskwala.com',
    'www.diskwala.com',
    'flezen.com',
    'www.flezen.com'
  ],

  // Cloudflare Turnstile CAPTCHA (Standard pass key used as fallback if env is unset)
  turnstile: {
    siteKey: (typeof import.meta !== 'undefined' && import.meta.env?.PUBLIC_TURNSTILE_SITE_KEY) || (typeof process !== 'undefined' && process.env?.PUBLIC_TURNSTILE_SITE_KEY) || '1x00000000000000000000AA'
  },
  
  // Video Resolution Backend API Configuration
  videoApi: {
    endpoint: '/api/resolve'
  },

  // Contact & Support
  supportEmail: 'support@terawala.in'
};
