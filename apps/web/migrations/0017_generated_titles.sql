-- A title the model wrote for the start of the first question. It applies only while that text is unchanged.
-- A title chosen by the member stays in chat_titles and takes precedence.
CREATE TABLE generated_titles (
    owner TEXT NOT NULL REFERENCES members(name),
    chat TEXT NOT NULL,
    subject TEXT NOT NULL,
    attempt TEXT NOT NULL UNIQUE,
    title TEXT NOT NULL CHECK(length(title) BETWEEN 1 AND 52),
    PRIMARY KEY(owner,chat)
) STRICT;
