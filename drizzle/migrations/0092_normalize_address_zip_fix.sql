-- Fix normalize_property_address (migration 0092).
--
-- 0091's ZIP strip used an unanchored word-boundary pattern
-- ('\m[0-9]{5}(-[0-9]{4})?\M'), which matches ANY five-digit
-- word — including the house number. Live proof (2026-12-05):
-- both 18100 forms normalized to "sw 139th ct miami", the house
-- number gone, so two houses on the same street would have
-- collided on one property key. The strip is now anchored to the
-- end of the string, where a postal ZIP actually sits; a leading
-- house number is never touched. Everything else in the function
-- is byte-identical to 0091, and the COMMENT's example
-- ("18100 sw 139th ct miami") is now what the function returns.
--
-- tenant-audit: reviewed — pure IMMUTABLE text function, no
-- table access; only the match expression changes, the 0091
-- authorization is untouched.

CREATE OR REPLACE FUNCTION public.normalize_property_address(p_address text)
RETURNS text
LANGUAGE plpgsql IMMUTABLE SET search_path = public
AS $$
DECLARE
  v text;
BEGIN
  v := lower(trim(coalesce(p_address, '')));
  IF v = '' THEN RETURN NULL; END IF;
  -- Punctuation and hyphens become spaces ("Miami-Dade" -> "miami dade").
  v := regexp_replace(v, '[-.,#''"]', ' ', 'g');
  v := regexp_replace(v, '\s+', ' ', 'g');
  v := trim(v);
  -- The county is never part of a postal address; drop it.
  v := regexp_replace(v, '\ymiami dade county\y', ' ', 'g');
  v := regexp_replace(v, '\ybroward county\y', ' ', 'g');
  v := regexp_replace(v, '\ycounty\y', ' ', 'g');
  -- The state and the ZIP: the geocoded long form carries neither,
  -- so a match must not depend on them. The ZIP strip is anchored
  -- to the END of the string — an unanchored five-digit match also
  -- eats the house number (0091 bug: "18100" vanished).
  v := regexp_replace(v, '\yflorida\y', ' ', 'g');
  v := regexp_replace(v, '\yfl\y', ' ', 'g');
  v := regexp_replace(v, '\m[0-9]{5}(-[0-9]{4})?\s*$', '', 'g');
  -- Multi-word directionals first, then single words.
  v := regexp_replace(v, '\ysouth west\y', ' sw ', 'g');
  v := regexp_replace(v, '\ysouth east\y', ' se ', 'g');
  v := regexp_replace(v, '\ynorth west\y', ' nw ', 'g');
  v := regexp_replace(v, '\ynorth east\y', ' ne ', 'g');
  v := regexp_replace(v, '\ysouthwest\y', ' sw ', 'g');
  v := regexp_replace(v, '\ysoutheast\y', ' se ', 'g');
  v := regexp_replace(v, '\ynorthwest\y', ' nw ', 'g');
  v := regexp_replace(v, '\ynortheast\y', ' ne ', 'g');
  v := regexp_replace(v, '\ynorth\y', ' n ', 'g');
  v := regexp_replace(v, '\ysouth\y', ' s ', 'g');
  v := regexp_replace(v, '\yeast\y', ' e ', 'g');
  v := regexp_replace(v, '\ywest\y', ' w ', 'g');
  -- Street suffixes to their postal abbreviations.
  v := regexp_replace(v, '\ystreet\y', ' st ', 'g');
  v := regexp_replace(v, '\yavenue\y', ' ave ', 'g');
  v := regexp_replace(v, '\yboulevard\y', ' blvd ', 'g');
  v := regexp_replace(v, '\ydrive\y', ' dr ', 'g');
  v := regexp_replace(v, '\yroad\y', ' rd ', 'g');
  v := regexp_replace(v, '\ycourt\y', ' ct ', 'g');
  v := regexp_replace(v, '\yplace\y', ' pl ', 'g');
  v := regexp_replace(v, '\ylane\y', ' ln ', 'g');
  v := regexp_replace(v, '\yterrace\y', ' ter ', 'g');
  v := regexp_replace(v, '\ycircle\y', ' cir ', 'g');
  v := regexp_replace(v, '\yparkway\y', ' pkwy ', 'g');
  v := regexp_replace(v, '\yhighway\y', ' hwy ', 'g');
  v := regexp_replace(v, '\ytrail\y', ' trl ', 'g');
  v := regexp_replace(v, '\yplaza\y', ' plz ', 'g');
  v := regexp_replace(v, '\ysquare\y', ' sq ', 'g');
  v := regexp_replace(v, '\s+', ' ', 'g');
  v := trim(v);
  IF v = '' THEN RETURN NULL; END IF;
  RETURN v;
END;
$$;

COMMENT ON FUNCTION public.normalize_property_address(text) IS
  'Canonical property-address key: lowercased, punctuation-free, directionals and street suffixes folded to postal abbreviations, county/state/ZIP dropped. "18100, Southwest 139th Court, Miami, Miami-Dade County" and "18100 SW 139TH CT, MIAMI, FL, 33177" both normalize to "18100 sw 139th ct miami".';
