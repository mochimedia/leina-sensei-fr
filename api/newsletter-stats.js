
module.exports = async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");

  if (req.method !== "GET") {
    return res.status(405).json({
      error: "Méthode non autorisée"
    });
  }

  const supabaseUrl = process.env.SUPABASE_URL
    ?.replace(/\/rest\/v1\/?$/, "")
    .replace(/\/$/, "");

  const publicKey = process.env.SUPABASE_PUBLISHABLE_KEY;
  const secretKey = process.env.SUPABASE_SECRET_KEY;
  const adminEmail = process.env.NEWSLETTER_ADMIN_EMAIL;
  const postmarkToken = process.env.POSTMARK_SERVER_TOKEN;

  if (
    !supabaseUrl ||
    !publicKey ||
    !secretKey ||
    !adminEmail ||
    !postmarkToken
  ) {
    return res.status(500).json({
      error: "Configuration manquante"
    });
  }

  const authorization = req.headers.authorization || "";

  if (!authorization.startsWith("Bearer ")) {
    return res.status(401).json({
      error: "Connexion requise"
    });
  }

  const dbHeaders = {
    apikey: secretKey,
    "Content-Type": "application/json"
  };

  if (!secretKey.startsWith("sb_secret_")) {
    dbHeaders.Authorization = `Bearer ${secretKey}`;
  }

  const postmarkHeaders = {
    Accept: "application/json",
    "X-Postmark-Server-Token": postmarkToken
  };

  const normalize = value =>
    String(value || "").trim().toLowerCase();

  const rate = (value, total) =>
    total > 0
      ? Math.round((value / total) * 1000) / 10
      : null;

  async function getStats(tag) {
    const params = new URLSearchParams({
      messagestream: "broadcast"
    });

    if (tag) {
      params.set("tag", tag);
    }

    const response = await fetch(
      `https://api.postmarkapp.com/stats/outbound?${params}`,
      {
        headers: postmarkHeaders,
        signal: AbortSignal.timeout(15000)
      }
    );

    if (!response.ok) {
      throw new Error(
        `Erreur Postmark : ${response.status}`
      );
    }

    const data = await response.json();

    const sent = Number(data.Sent || 0);
    const bounced = Number(data.Bounced || 0);
    const opens = Number(data.Opens || 0);
    const uniqueOpens = Number(data.UniqueOpens || 0);
    const clicks = Number(data.TotalClicks || 0);
    const uniqueClicks = Number(data.UniqueLinksClicked || 0);
    const spam = Number(data.SpamComplaints || 0);
    const openTracked = Number(data.WithOpenTracking || 0);
    const linkTracked = Number(data.WithLinkTracking || 0);

    return {
      sent,
      bounced,
      opens,
      unique_opens: uniqueOpens,
      clicks,
      unique_clicks: uniqueClicks,
      spam_complaints: spam,
      open_tracked: openTracked,
      link_tracked: linkTracked,
      open_rate: rate(uniqueOpens, openTracked),
      bounce_rate: rate(bounced, sent),
      spam_rate: rate(spam, sent),
      non_bounce_rate: rate(
        Math.max(0, sent - bounced),
        sent
      )
    };
  }

  async function getUnsubscribedCount() {
    const response = await fetch(
      `${supabaseUrl}/rest/v1/newsletter_unsubscribes?select=email&limit=1`,
      {
        headers: {
          ...dbHeaders,
          Prefer: "count=exact"
        }
      }
    );

    if (!response.ok) {
      throw new Error(
        "Impossible de récupérer les désinscriptions"
      );
    }

    const range = response.headers.get("content-range");
    const total = range?.split("/")[1];

    return total && /^\d+$/.test(total)
      ? Number(total)
      : null;
  }

  try {
    // Vérification de la connexion administrateur

    const authResponse = await fetch(
      `${supabaseUrl}/auth/v1/user`,
      {
        headers: {
          apikey: publicKey,
          Authorization: authorization
        }
      }
    );

    const user = await authResponse.json();

    if (
      !authResponse.ok ||
      normalize(user.email) !== normalize(adminEmail)
    ) {
      return res.status(403).json({
        error: "Accès interdit"
      });
    }

    // Récupération des campagnes envoyées

    const campaignsResponse = await fetch(
      `${supabaseUrl}/rest/v1/newsletter_campaigns?select=id,subject,sent_at,status,recipients_count,sent_count,failed_count&status=in.(sent,partial)&order=sent_at.desc,id.desc&limit=30`,
      {
        headers: dbHeaders
      }
    );

    if (!campaignsResponse.ok) {
      throw new Error(
        "Impossible de récupérer les campagnes"
      );
    }

    const campaigns = await campaignsResponse.json();

    // Statistiques globales

    const [globalStats, unsubscribed] =
      await Promise.all([
        getStats(),
        getUnsubscribedCount()
      ]);

    // Statistiques individuelles

    const campaignStats = [];

    for (let i = 0; i < campaigns.length; i += 5) {
      const batch = campaigns.slice(i, i + 5);

      const results = await Promise.all(
        batch.map(async campaign => {
          try {
            const stats = await getStats(
              `newsletter-${campaign.id}`
            );

            return {
              ...campaign,
              stats_available: stats.sent > 0,
              stats
            };

          } catch (error) {
            return {
              ...campaign,
              stats_available: false,
              stats: null,
              error: "Statistiques indisponibles"
            };
          }
        })
      );

      campaignStats.push(...results);
    }

    return res.status(200).json({
      success: true,

      global: {
        ...globalStats,
        unsubscribed
      },

      campaigns: campaignStats,

      updated_at: new Date().toISOString()
    });

  } catch (error) {
    console.error(
      "Erreur statistiques newsletter",
      error.message
    );

    return res.status(500).json({
      error: "Impossible de récupérer les statistiques"
    });
  }
};
