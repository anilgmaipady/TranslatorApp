export async function issueAzureToken(speechKey, speechRegion) {
  const response = await fetch(
    `https://${speechRegion}.api.cognitive.microsoft.com/sts/v1.0/issueToken`,
    {
      method: "POST",
      headers: {
        "Ocp-Apim-Subscription-Key": speechKey,
        "Content-Type": "application/x-www-form-urlencoded",
      },
    }
  );

  if (!response.ok) {
    return { error: await response.text(), status: response.status };
  }

  return { token: await response.text() };
}
