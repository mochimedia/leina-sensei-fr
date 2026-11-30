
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

  const secretKey = process.env.SUPABASE_SECRET_KEY;
  const publicKey = process.env.SUPABASE_PUBLISHABLE_KEY;
  const adminEmail = process.env.NEWSLETTER_ADMIN_EMAIL;

  if (
    !supabaseUrl ||
    !secretKey ||
    !publicKey ||
    !adminEmail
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

  try {

    // 1. Vérifier l'identité de l'administrateur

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
      user.email?.toLowerCase() !==
        adminEmail.trim().toLowerCase()
    ) {
      return res.status(403).json({
        error: "Accès interdit"
      });
    }

    // 2. Préparer la connexion Supabase

    const headers = {
      apikey: secretKey
    };

    if (!secretKey.startsWith("sb_secret_")) {
      headers.Authorization = `Bearer ${secretKey}`;
    }

    // 3. Récupérer l'historique des campagnes

    const campaigns = [];
    let offset = 0;
    const pageSize = 100;

    while (true) {

      const response = await fetch(
        `${supabaseUrl}/rest/v1/newsletter_campaigns?select=*&order=created_at.desc,id.desc&limit=${pageSize}&offset=${offset}`,
        { headers }
      );

      if (!response.ok) {
        throw new Error("Erreur Supabase");
      }

      const page = await response.json();

      if (!Array.isArray(page)) {
        throw new Error("Réponse invalide");
      }

      if (page.length === 0) {
        break;
      }

      campaigns.push(...page);
      offset += page.length;
    }

    // 4. Calculer les statistiques

    const stats = {
      total_campaigns: campaigns.length,

      sent_campaigns: campaigns.filter(
        campaign => campaign.status === "sent"
      ).length,

      draft_campaigns: campaigns.filter(
        campaign => campaign.status === "draft"
      ).length,

      total_emails_sent: campaigns.reduce(
        (total, campaign) =>
          total + Number(campaign.sent_count || 0),
        0
      ),

      total_emails_failed: campaigns.reduce(
        (total, campaign) =>
          total + Number(campaign.failed_count || 0),
        0
      )
    };

    // 5. Retourner l'historique

    return res.status(200).json({
      success: true,
      stats,
      campaigns
    });

  } catch (error) {

    console.error("Erreur historique newsletter");

    return res.status(500).json({
      error: "Impossible de récupérer l'historique"
    });

  }
};
