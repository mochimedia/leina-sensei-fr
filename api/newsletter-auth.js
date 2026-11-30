
module.exports = async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");

  if (req.method !== "POST") {
    return res.status(405).json({
      error: "Méthode non autorisée"
    });
  }

  const supabaseUrl = process.env.SUPABASE_URL
    ?.replace(/\/rest\/v1\/?$/, "")
    .replace(/\/$/, "");

  const publicKey = process.env.SUPABASE_PUBLISHABLE_KEY;
  const adminEmail = process.env.NEWSLETTER_ADMIN_EMAIL;

  if (!supabaseUrl || !publicKey || !adminEmail) {
    return res.status(500).json({
      error: "Configuration manquante"
    });
  }

  const { email, password } = req.body || {};

  if (
    typeof email !== "string" ||
    typeof password !== "string" ||
    !email.trim() ||
    !password
  ) {
    return res.status(400).json({
      error: "Identifiants manquants"
    });
  }

  const cleanEmail = email.trim().toLowerCase();

  if (cleanEmail !== adminEmail.trim().toLowerCase()) {
    return res.status(401).json({
      error: "Identifiants incorrects"
    });
  }

  try {
    const response = await fetch(
      `${supabaseUrl}/auth/v1/token?grant_type=password`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          apikey: publicKey
        },
        body: JSON.stringify({
          email: cleanEmail,
          password
        })
      }
    );

    const data = await response.json();

    if (
      !response.ok ||
      !data.access_token ||
      data.user?.email?.toLowerCase() !==
        adminEmail.trim().toLowerCase()
    ) {
      return res.status(401).json({
        error: "Identifiants incorrects"
      });
    }

    return res.status(200).json({
      success: true,
      access_token: data.access_token,
      expires_in: data.expires_in
    });

  } catch (error) {
    console.error("Erreur authentification");

    return res.status(500).json({
      error: "Connexion impossible"
    });
  }
};
