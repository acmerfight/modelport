-- A title chosen by the member. Without a row the first question still names the chat.
CREATE TABLE chat_titles (
    owner TEXT NOT NULL REFERENCES members(name),
    chat TEXT NOT NULL,
    title TEXT NOT NULL CHECK(length(title) BETWEEN 1 AND 52),
    PRIMARY KEY(owner,chat)
) STRICT;
