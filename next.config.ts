import type { NextConfig } from "next";

const config: NextConfig = {
  poweredByHeader: false,
  async headers() {
    return [
      {
        source: "/:path*",
        headers: [
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "Referrer-Policy", value: "no-referrer" },
        ],
      },
      ...["/api/:path*","/auth/callback","/embed"].map(source=>({source,headers:[
        {key:"Cache-Control",value:"no-store"},
        {key:"X-Robots-Tag",value:"noindex, nofollow"},
      ]})),
    ];
  },
};

export default config;
